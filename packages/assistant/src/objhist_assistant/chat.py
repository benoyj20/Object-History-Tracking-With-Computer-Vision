"""Ask the assistant questions about the history from a terminal.

    uv run python -m objhist_assistant.chat [--preset NAME|PATH] [--history PATH]
        [--model MODEL] [--no-fallback]

Needs Claude API credentials: run `ant auth login` once, or set ANTHROPIC_API_KEY. The history
is opened read-only. Each answer is followed by a line naming the data and model behind it.
Type `quit` or press Ctrl-D to stop.
"""

import argparse
import sys
from contextlib import closing
from pathlib import Path

from objhist_assistant.agent import (
    MODEL_ENV_VAR,
    Answer,
    AssistantError,
    Conversation,
    create_client,
)
from objhist_assistant.history_reader import (
    HistoryReader,
    HistoryReaderError,
    open_history_readonly,
)
from objhist_assistant.presets import (
    PRESET_ENV_VAR,
    PresetError,
    ResolvedPreset,
    load_preset,
    resolve_preset,
)
from objhist_tracking.history_store import default_history_path

QUIT_WORDS = frozenset({"quit", "exit"})


def describe_data(resolved: ResolvedPreset) -> str:
    preset = resolved.preset
    title = f"Data: preset {preset.name!r}"
    lines = [
        f"{title} ({preset.description})" if preset.description else title,
        (
            f"  {preset.tracker_version} runs of {len(resolved.runs)} sessions, "
            f"detector {preset.detector_version}"
        ),
    ]
    if resolved.sessions_without_run:
        lines.append(
            "  Not counted with this preset, so unavailable: "
            + ", ".join(resolved.sessions_without_run)
        )
    return "\n".join(lines)


def describe_answer(answer: Answer) -> str:
    tools = list(dict.fromkeys(call.name for call in answer.tool_calls))
    parts = [
        f"model {' then '.join(answer.models)}"
        + (" (refusal fallback)" if answer.fell_back else ""),
        "tools: " + (", ".join(tools) if tools else "none"),
    ]
    if any(call.is_error for call in answer.tool_calls):
        parts.append("some tool calls were rejected")
    return "[" + "; ".join(parts) + "]"


def run(conversation: Conversation) -> None:
    while True:
        try:
            question = input("\nyou> ").strip()
        except EOFError:
            print()
            return
        if not question:
            continue
        if question.lower() in QUIT_WORDS:
            return
        try:
            answer = conversation.ask(question)
        except (AssistantError, ValueError) as error:
            print(f"error: {error}", file=sys.stderr)
            continue
        print(f"\nassistant> {answer.text}")
        print(describe_answer(answer))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument(
        "--preset", help=f"data preset name or .toml file (default: ${PRESET_ENV_VAR} or default)"
    )
    parser.add_argument(
        "--history",
        type=Path,
        default=None,
        help="SQLite history file (default: $OBJHIST_DATA_DIR/histories/history.sqlite)",
    )
    parser.add_argument("--model", help=f"Claude model (default: ${MODEL_ENV_VAR} or the default)")
    parser.add_argument(
        "--no-fallback",
        action="store_true",
        help="do not retry declined requests on Anthropic's recommended fallback model",
    )
    args = parser.parse_args(argv)

    try:
        preset = load_preset(args.preset)
        client = create_client()
        connection = open_history_readonly(args.history or default_history_path())
    except (PresetError, HistoryReaderError, AssistantError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1

    with closing(connection):
        try:
            resolved = resolve_preset(connection, preset)
            reader = HistoryReader(connection, resolved)
            conversation = Conversation(
                client, reader, model=args.model, refusal_fallback=not args.no_fallback
            )
        except (PresetError, HistoryReaderError, AssistantError) as error:
            print(f"error: {error}", file=sys.stderr)
            return 1
        print(describe_data(resolved))
        print(f"Model: {conversation.model}. Type 'quit' or press Ctrl-D to stop.")
        run(conversation)
    return 0


if __name__ == "__main__":
    sys.exit(main())
