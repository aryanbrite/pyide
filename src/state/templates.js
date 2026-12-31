export const TEMPLATES = [
  {
    id: 'hello',
    icon: '▶',
    tone: '',
    title: 'hello world',
    desc: 'one file, one print, runs instantly',
    files: {
      'main.py': `print("hello, world")

name = "friend"
for i in range(3):
    print(f"{i}: hi {name}")
`,
    },
  },
  {
    id: 'numpy',
    icon: '▦',
    tone: 'm',
    title: 'numpy playground',
    desc: 'numpy and matplotlib, one click away',
    files: {
      'main.py': `import sys

try:
    import numpy as np
except ImportError:
    print("numpy is not loaded in this tab yet.")
    print("open packages (top right), install numpy, then run again.")
    sys.exit(0)

print("numpy", np.__version__)
a = np.arange(12).reshape(3, 4)
print(a)
print("mean per column:", a.mean(axis=0))
print("transpose:\\n", a.T)
`,
    },
  },
  {
    id: 'dsa',
    icon: '◇',
    tone: 'l',
    title: 'dsa scratchpad',
    desc: 'stdin, stdout and a stopwatch',
    files: {
      'main.py': `"""Paste a problem here. stdin comes from the stdin box above the output."""

import time


def solve(nums, target):
    seen = {}
    for i, n in enumerate(nums):
        if target - n in seen:
            return [seen[target - n], i]
        seen[n] = i
    return []


def main():
    raw = input("nums: ")
    nums = [int(x) for x in raw.replace(",", " ").split()]
    target = int(input("target: "))

    started = time.perf_counter()
    answer = solve(nums, target)
    elapsed = (time.perf_counter() - started) * 1000

    print("answer:", answer)
    print(f"took {elapsed:.3f} ms")


if __name__ == "__main__":
    main()
`,
    },
  },
];

export function filesFor(templateId) {
  const template = TEMPLATES.find((t) => t.id === templateId) || TEMPLATES[0];
  return JSON.parse(JSON.stringify(template.files));
}
