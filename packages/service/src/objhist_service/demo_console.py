"""Terminal output for the full demo: step headings that say what each step does and what its
result shows, colours, and a spinner while a step works or the demo waits, so the terminal
never looks stuck.

Plain ASCII only, so every Windows console can show it. Colours only on a terminal that can
show them, and never when `NO_COLOR` is set (https://no-color.org)."""

import os
import sys
import textwrap
import threading
import time
from types import TracebackType
from typing import Self, TextIO

SPINNER_FRAMES = "|/-\\"
FRAME_SECONDS = 0.15
TEXT_WIDTH = 92
INDENT = "   "

BOLD = "1"
DIM = "2"
RED = "31"
GREEN = "32"
YELLOW = "33"
CYAN = "36"

_WINDOWS_ENABLE_VIRTUAL_TERMINAL_PROCESSING = 0x0004
_WINDOWS_STD_OUTPUT_HANDLE = -11


def _windows_terminal_colours() -> bool:
    """Turn on ANSI colour codes in a Windows console; False where it cannot."""
    import ctypes

    kernel32 = ctypes.windll.kernel32
    handle = kernel32.GetStdHandle(_WINDOWS_STD_OUTPUT_HANDLE)
    mode = ctypes.c_uint32()
    if not kernel32.GetConsoleMode(handle, ctypes.byref(mode)):
        return False
    wanted = mode.value | _WINDOWS_ENABLE_VIRTUAL_TERMINAL_PROCESSING
    return bool(kernel32.SetConsoleMode(handle, wanted))


def colours_wanted(stream: TextIO, environment: dict[str, str] | None = None) -> bool:
    env = os.environ if environment is None else environment
    if "NO_COLOR" in env or not stream.isatty():
        return False
    return _windows_terminal_colours() if sys.platform == "win32" else True


class Console:
    """Where the demo writes, and whether it may colour the text."""

    def __init__(self, stream: TextIO | None = None, *, colours: bool | None = None) -> None:
        self.stream = stream or sys.stdout
        self.colours = colours_wanted(self.stream) if colours is None else colours

    def style(self, text: str, *codes: str) -> str:
        if not self.colours or not codes:
            return text
        return f"\033[{';'.join(codes)}m{text}\033[0m"

    def print(self, text: str = "") -> None:
        print(text, file=self.stream, flush=True)

    def heading(self, title: str, description: str, result: str | None = None) -> None:
        """`== title`, what the step does, and what its result below shows."""
        self.print()
        self.print(self.style(f"== {title}", BOLD, CYAN))
        for line in textwrap.wrap(description, TEXT_WIDTH - len(INDENT)):
            self.print(f"{INDENT}{line}")
        if result is not None:
            wrapped = textwrap.wrap(f"Result: {result}", TEXT_WIDTH - len(INDENT))
            for line in wrapped:
                self.print(self.style(f"{INDENT}{line}", YELLOW))

    def done(self, seconds: float) -> None:
        self.print(self.style(f"{INDENT}done in {seconds:.0f} s", GREEN))

    def error(self, text: str) -> None:
        print(self.style(f"error: {text}", BOLD, RED), file=sys.stderr, flush=True)

    def spinner(self, label: str) -> "Spinner":
        return Spinner(label, self)


def indented(text: str) -> str:
    """Another command's output, indented under the step that ran it."""
    return "\n".join(f"{INDENT}{line}" for line in text.strip().splitlines())


class Spinner:
    """`| label (12 s)` turning on one line while the `with` block runs, cleared at the end.

    On a terminal only; when the output goes to a file or a pipe it writes the label once,
    since a line rewritten in place would fill a log with copies."""

    def __init__(self, label: str, console: Console) -> None:
        self.label = label
        self._console = console
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._started = time.monotonic()
        self._widest = 0

    def frame_text(self, index: int, elapsed_seconds: float) -> str:
        frame = SPINNER_FRAMES[index % len(SPINNER_FRAMES)]
        return f"{INDENT}{frame} {self.label} ({elapsed_seconds:.0f} s)"

    @property
    def elapsed_seconds(self) -> float:
        return time.monotonic() - self._started

    def __enter__(self) -> Self:
        self._started = time.monotonic()
        if self._console.stream.isatty():
            self._thread = threading.Thread(target=self._spin, daemon=True)
            self._thread.start()
        else:
            self._console.print(f"{INDENT}... {self.label}")
        return self

    def _spin(self) -> None:
        stream = self._console.stream
        index = 0
        while not self._stop.wait(FRAME_SECONDS):
            text = self.frame_text(index, self.elapsed_seconds)
            self._widest = max(self._widest, len(text))
            stream.write("\r" + self._console.style(text, CYAN))
            stream.flush()
            index += 1

    def __exit__(
        self,
        _type: type[BaseException] | None,
        _error: BaseException | None,
        _traceback: TracebackType | None,
    ) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join()
            self._console.stream.write("\r" + " " * self._widest + "\r")
            self._console.stream.flush()
