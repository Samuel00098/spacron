# ConPTY repaints the whole screen on every resize

Measured 2026-12-23 on Windows build 26300 with the inbox ConPTY (kernel32) and
portable-pty-style flags: every `ResizePseudoConsole`, even to the same size, makes it emit
`ESC[H` plus one line per row. pywinpty bundles a newer OpenConsole that stays
silent, so it does not reproduce this.

If xterm has fewer rows than that repaint, it scrolls: blank band on top and
repeated prompts in scrollback. So replay buffered output at the grid it was
drawn for (`getSessionReplay`), skip same-size resizes, and coalesce shell
resizes instead of sending one per frame.
