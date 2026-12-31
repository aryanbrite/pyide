/** The project a first-time visitor lands in. It should run and teach something. */

export const STARTER_FILES = {
  'main.py': `"""Welcome to pyide.

Press run (Ctrl/Cmd + Enter) and this executes in your browser.
No server, no install. Edit anything and it saves as you type.
"""

import sys

from helpers import banner, fib, PALETTE

print(banner("hello from python"))
print(f"python {sys.version.split()[0]} running on webassembly")
print(f"local time: {__import__('datetime').datetime.now():%H:%M:%S}")
print()

print("the first twelve fibonacci numbers")
for i in range(12):
    print(f"  fib({i:>2}) = {fib(i)}")

print()
print("a dict, a comprehension, and a f-string:")
squares = {n: n * n for n in range(1, 6)}
for n, sq in squares.items():
    print(f"  {n} squared is {sq}")

print()
print("a palette to borrow from")
for name, hex_code in PALETTE.items():
    print(f"  {name:<9} {hex_code}")

print()
print("try this: change the number in range(12) and press run again.")
`,
  'helpers.py': `"""A second file, imported by main.py. Multi-file projects just work."""


def banner(text):
    width = len(text) + 4
    return "\\n".join(
        [
            "╭" + "─" * width + "╮",
            "│  " + text + "  │",
            "╰" + "─" * width + "╯",
        ]
    )


def fib(n):
    a, b = 0, 1
    for _ in range(n):
        a, b = b, a + b
    return a


PALETTE = {
    "pink": "#ff8ad4",
    "lavender": "#a78bfa",
    "mint": "#7cf0c9",
    "sky": "#7cc7ff",
    "amber": "#ffcf7a",
}
`,
  'notes.md': `# notes

- everything here is saved in this browser, in IndexedDB
- push to GitHub when you want a copy you cannot lose, or a link you can share
- \`pip install numpy\` works from the package button above the output
- input() reads from the stdin box
`,
};

export const EMPTY_FILES = {
  'main.py': `print("hello, world")\n`,
};

export function projectNameFromDate(date = new Date()) {
  const slug = date
    .toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })
    .toLowerCase()
    .replace(/\s+/g, '-');
  return `python-${slug}`;
}
