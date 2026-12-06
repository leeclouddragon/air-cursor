//! Borrow the common JSON fields from the current stdout frame. Parse unions only
//! after inspecting their method/type. Unrecognized extensions are skipped by serde.
use serde::Deserialize;
use serde_json::value::RawValue;
use std::borrow::Cow;

pub(super) type Text<'a> = Cow<'a, str>;
pub(super) type Raw<'a> = Option<&'a RawValue>;

#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Frame<'a> {
    #[serde(borrow)]
    pub method: Text<'a>,
    #[serde(borrow, rename = "type")]
    pub kind: Text<'a>,
    pub id: Raw<'a>,
    pub result: Raw<'a>,
    pub params: Raw<'a>,
    pub error: Raw<'a>,
    pub message: Raw<'a>,
    pub event: Raw<'a>,
    pub request: Raw<'a>,
    #[serde(borrow)]
    pub request_id: Text<'a>,
    #[serde(borrow)]
    pub session_id: Text<'a>,
    #[serde(borrow)]
    pub conversation_id: Text<'a>,
    pub step_update: Raw<'a>,
    pub is_error: bool,
    #[serde(borrow)]
    pub errors: Vec<Text<'a>>,
}
#[derive(Default, Deserialize)]
pub(super) struct Failure<'a> {
    #[serde(default, borrow)]
    pub message: Text<'a>,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Rpc<'a> {
    #[serde(borrow)]
    pub thread: Option<Ident<'a>>,
    pub turn: Option<TurnInfo<'a>>,
    #[serde(borrow)]
    pub session_id: Text<'a>,
    #[serde(borrow)]
    pub thread_id: Text<'a>,
    #[serde(borrow)]
    pub item_id: Text<'a>,
    pub summary_index: usize,
    #[serde(borrow)]
    pub delta: Text<'a>,
    pub item: Option<Item<'a>>,
    pub command: Option<Text<'a>>,
    pub reason: Option<Text<'a>>,
    pub permissions: Raw<'a>,
    pub error: Option<Failure<'a>>,
    pub will_retry: bool,
}
#[derive(Deserialize)]
pub(super) struct Ident<'a> {
    #[serde(borrow)]
    pub id: Text<'a>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct TurnInfo<'a> {
    #[serde(borrow)]
    pub id: Text<'a>,
    #[serde(borrow)]
    pub status: Text<'a>,
    pub error: Option<Failure<'a>>,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Item<'a> {
    #[serde(borrow)]
    pub id: Text<'a>,
    #[serde(rename = "type", borrow)]
    pub kind: Text<'a>,
    #[serde(borrow)]
    pub text: Text<'a>,
    pub command: Option<Text<'a>>,
    pub tool: Option<Text<'a>>,
    pub status: Option<Text<'a>>,
    pub summary: Raw<'a>,
    pub aggregated_output: Option<Text<'a>>,
    #[serde(borrow)]
    pub changes: Vec<Change<'a>>,
}
#[derive(Deserialize)]
pub(super) struct Change<'a> {
    #[serde(borrow)]
    pub path: Text<'a>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct AgyStepUpdate<'a> {
    #[serde(borrow)]
    pub conversation_id: Text<'a>,
    pub step_index: u64,
    #[serde(borrow)]
    pub state: Text<'a>,
    #[serde(borrow)]
    pub step_type: Text<'a>,
    #[serde(borrow)]
    pub text_delta: Text<'a>,
    #[serde(borrow)]
    pub thinking_delta: Text<'a>,
    #[serde(borrow)]
    pub tool_name: Text<'a>,
    pub tool_info: Option<AgyToolInfo<'a>>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct AgyToolInfo<'a> {
    #[serde(borrow)]
    pub name: Text<'a>,
    pub parameters: Raw<'a>,
    #[serde(borrow)]
    pub output: Option<Text<'a>>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct AgyResult<'a> {
    #[serde(borrow)]
    pub conversation_id: Text<'a>,
    #[serde(borrow)]
    pub status: Text<'a>,
    #[serde(borrow)]
    pub response: Text<'a>,
    #[serde(borrow)]
    pub error: Text<'a>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Block<'a> {
    #[serde(borrow)]
    pub thinking: Text<'a>,
    #[serde(borrow, rename = "type")]
    pub kind: Text<'a>,
    #[serde(borrow)]
    pub text: Text<'a>,
    #[serde(borrow)]
    pub name: Text<'a>,
    #[serde(borrow)]
    pub id: Text<'a>,
    #[serde(borrow)]
    pub tool_use_id: Text<'a>,
    pub input: Raw<'a>,
    pub content: Raw<'a>,
    pub is_error: bool,
}
#[derive(Deserialize)]
pub(super) struct ClaudeMessage<'a> {
    #[serde(default, borrow)]
    pub content: Raw<'a>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct StreamEvent<'a> {
    #[serde(borrow, rename = "type")]
    pub kind: Text<'a>,
    pub delta: Option<Block<'a>>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Control<'a> {
    #[serde(borrow)]
    pub subtype: Text<'a>,
    #[serde(borrow)]
    pub tool_name: Text<'a>,
    pub input: Raw<'a>,
}
pub(super) fn parse<'a, T: Deserialize<'a>>(raw: Raw<'a>) -> Result<T, String> {
    serde_json::from_str(raw.ok_or("missing CLI payload")?.get()).map_err(|e| e.to_string())
}
