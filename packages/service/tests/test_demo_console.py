import io

from objhist_service.demo_console import Console, Spinner, colours_wanted


class _Terminal(io.StringIO):
    def isatty(self) -> bool:
        return True


def test_console_colours_only_when_allowed() -> None:
    plain = Console(io.StringIO(), colours=False)
    coloured = Console(io.StringIO(), colours=True)

    assert plain.style("done", "32") == "done"
    assert coloured.style("done", "1", "32") == "\033[1;32mdone\033[0m"
    # Piped output and NO_COLOR never get colour codes.
    assert colours_wanted(io.StringIO(), {}) is False
    assert colours_wanted(_Terminal(), {"NO_COLOR": "1"}) is False


def test_console_heading_says_what_the_step_does_and_what_its_result_shows() -> None:
    stream = io.StringIO()

    Console(stream, colours=False).heading("1. Detect", "Finds the objects.", "One line a photo.")

    assert stream.getvalue().splitlines() == [
        "",
        "== 1. Detect",
        "   Finds the objects.",
        "   Result: One line a photo.",
    ]


def test_spinner_turns_on_a_terminal_and_writes_its_label_once_elsewhere() -> None:
    spinner = Spinner("Counting", Console(io.StringIO(), colours=False))
    assert [spinner.frame_text(i, 12.4) for i in range(5)] == [
        "   | Counting (12 s)",
        "   / Counting (12 s)",
        "   - Counting (12 s)",
        "   \\ Counting (12 s)",
        "   | Counting (12 s)",
    ]

    log = io.StringIO()
    with Spinner("Counting", Console(log, colours=False)):
        pass
    assert log.getvalue() == "   ... Counting\n"

    terminal = _Terminal()
    with Spinner("Counting", Console(terminal, colours=False)):
        pass
    # On a terminal the line is cleared at the end, so the next output starts clean.
    assert terminal.getvalue().endswith("\r")
