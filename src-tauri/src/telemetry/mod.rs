//! 内核级零分配内存与 Swap 探针。将 CLI 子树与应用子树分别计数。
use crate::protocol::SystemMetrics;

pub struct TelemetryCollector;

impl TelemetryCollector {
    pub fn sample(app_root_pid: u32, cli_root_pids: &[u32]) -> SystemMetrics {
        #[cfg(target_os = "macos")]
        let (app, cli, swap) = darwin::sample(app_root_pid, cli_root_pids);
        #[cfg(not(target_os = "macos"))]
        let (app, cli, swap) = {
            let _ = app_root_pid;
            (0_u64, 0_u64, 0_u64)
        };

        const MIB: f64 = 1048576.0;
        let round1 = |b: u64| ((b as f64 / MIB) * 10.0).round() / 10.0;
        SystemMetrics {
            app_mb: round1(app),
            cli_mb: round1(cli),
            total_mb: round1(app + cli),
            active_clis: cli_root_pids.len(),
            swap_used_mb: round1(swap),
        }
    }
}

#[cfg(target_os = "macos")]
mod darwin {
    use std::mem::{size_of_val, MaybeUninit};

    fn footprint(pid: i32) -> u64 {
        let mut usage = MaybeUninit::<libc::rusage_info_v4>::uninit();
        // Darwin writes the complete V4 structure into the caller's buffer on success.
        unsafe {
            if libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V4, usage.as_mut_ptr().cast()) == 0 {
                usage.assume_init().ri_phys_footprint
            } else {
                0
            }
        }
    }

    fn subtree(root: u32, cli_roots: &[u32]) -> u64 {
        if root == 0 || root > i32::MAX as u32 {
            return 0;
        }
        // Keep DFS frontier at 4096 PIDs (16 KB stack) so macOS 512 KB GCD/worker threads never overflow.
        const MAX_FRONTIER: usize = 4096;
        let mut buffer = MaybeUninit::<[i32; MAX_FRONTIER]>::uninit();
        let stack = buffer.as_mut_ptr().cast::<i32>();
        unsafe {
            stack.write(root as i32);
        }
        let mut count = 1;
        let mut bytes = 0;
        while count > 0 {
            count -= 1;
            let pid = unsafe { stack.add(count).read() };
            if pid as u32 != root && cli_roots.contains(&(pid as u32)) {
                continue;
            }
            bytes += footprint(pid);
            let free = MAX_FRONTIER - count;
            if free == 0 {
                continue;
            }
            // libproc returns the number of PIDs, not the number of bytes.
            let n = unsafe {
                libc::proc_listchildpids(
                    pid,
                    stack.add(count).cast(),
                    (free * size_of::<i32>()) as i32,
                )
            };
            count += (n.max(0) as usize).min(free);
        }
        bytes
    }

    pub(super) fn sample(app: u32, cli: &[u32]) -> (u64, u64, u64) {
        let app_bytes = if cli.contains(&app) {
            0
        } else {
            subtree(app, cli)
        };
        let cli_bytes = cli
            .iter()
            .enumerate()
            .filter(|(i, p)| !cli[..*i].contains(p))
            .map(|(_, &pid)| subtree(pid, cli))
            .sum();
        let mut swap = MaybeUninit::<libc::xsw_usage>::uninit();
        let mut size = size_of_val(&swap);
        let used = unsafe {
            if libc::sysctlbyname(
                c"vm.swapusage".as_ptr(),
                swap.as_mut_ptr().cast(),
                &mut size,
                std::ptr::null_mut(),
                0,
            ) == 0
                && size == size_of_val(&swap)
            {
                swap.assume_init().xsu_used
            } else {
                0
            }
        };
        (app_bytes, cli_bytes, used)
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    #[test]
    fn sample_current_process_1000_times() {
        // Cargo runs Git and process-group tests in this same test binary.
        // Give the measured process its own tree so their children are excluded.
        const CHILD: &str = "AIR_CURSOR_TELEMETRY_TEST_CHILD";
        if std::env::var_os(CHILD).is_none() {
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "telemetry::tests::sample_current_process_1000_times",
                    "--nocapture",
                ])
                .env(CHILD, "1")
                .status()
                .unwrap();
            assert!(status.success());
            return;
        }
        let start = std::time::Instant::now();
        for _ in 0..1000 {
            assert!(TelemetryCollector::sample(std::process::id(), &[]).app_mb > 0.5);
        }
        let average = start.elapsed() / 1000;
        eprintln!("mean footprint sample {average:?}");
        assert!(
            average < std::time::Duration::from_micros(100),
            "{average:?}"
        );
    }
}
