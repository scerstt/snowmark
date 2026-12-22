# Snowmark

**How clean is your analog?**

Compares analog FPV recordings frame by frame and shows which source holds the most complete picture.

## Use it

Download **Snowmark** for Windows from [Releases](https://github.com/scerstt/snowmark/releases): `Snowmark.exe` runs without installing, `Snowmark-Setup.exe` installs it. The app isn't code-signed, so Windows may warn about an unknown publisher. Footage never leaves your computer.

The same interface also runs without installing anything: open `ui/index.html` in Chrome or Edge.

1. Add a recording for each receiver, goggle or antenna, and name it. There is no limit on the number of sources.
2. Leave **Same flight** ticked if they recorded the same flight. The recordings are lined up automatically, and you can correct any offset by hand. Untick it for separate flights.
3. Press **Run comparison**. A results dashboard opens when scoring finishes: the winner and key figures first, then frame quality, damage types, integrity over time, the frames side by side and a short report on each source.

**Load demo flight** adds three simulated receivers if you want to see it work first.

## The Snowmark score

Every frame scores 0 to 100%: the share of the picture that is free of interference. 100% means no static at all.

| Damage | What it looks for |
|---|---|
| Static and grain | Fine noise that the previous frame can't account for |
| Streaks | Thin horizontal dashes that appear out of nowhere |
| Tearing and roll | Lines knocked sideways, or the picture wrapping vertically |
| Colour noise or loss | Coloured blotches, or the picture dropping to black and white |
| Signal lost or frozen | Blank blue or black screens, or a moving picture that stops dead |

Grass and static both look busy. The difference is that grass moves smoothly from one frame to the next, so each frame is compared with the motion-tracked frame before it and only the unexplained part counts as damage. OSD text is left alone for the same reason.

**Detail** is shown beside the score but isn't part of it. A receiver that blurs its picture hides static and can score well. A much lower Detail than the other sources is the giveaway.

## Getting a fair result

- Record the same flight on every receiver at the same time, using a splitter or several receivers side by side.
- Use the same recording settings where you can. Heavy DVR compression smooths static away, and resizing does too. In simulated tests, the same static recorded at 720x480 and 1440x1080 scored within 2 points, but in the worst mix of sizes heavy static differed by about 10.
- Treat gaps of a point or so as a tie.
- The scoring thresholds were tuned on simulated interference, not on a library of real DVR footage. They live in the `tune` block in `engine/src/lib.rs`.

## Formats

| Container | Video |
|---|---|
| MP4, MOV | H.264, H.265 (if your GPU supports it), AV1, VP9, Motion JPEG |
| AVI | Motion JPEG, H.264, H.265. Files cut short by a power loss are fine |
| TS | H.264, H.265 |
| MKV, WebM | H.264, H.265, AV1, VP9, VP8, Motion JPEG |

## How it's built

| Folder | What's in it |
|---|---|
| `engine/` | The scoring engine, in Rust. Compiled to WebAssembly so each source can be scored in its own worker, right beside its video decoder |
| `src-tauri/` | The Windows app shell, in Rust, using [Tauri](https://tauri.app) |
| `ui/` | The interface, file parsers and time alignment |
| `test/` | Tests, plus `reference.js`, the original JavaScript engine that the Rust one is checked against |

Building needs Rust with the `wasm32-unknown-unknown` target, the Visual Studio C++ Build Tools and Node.js.

    npm install
    npm run build              # app and installer, in target/release
    npm run engine             # only recompile the scoring engine

## Tests

    node test/accuracy.js      # known faults in, expected scores out, and Rust against the reference (add 0/4 .. 3/4 to run in parallel shards)
    node test/sync.js          # time alignment and ranking
    node test/desktop.js       # launches the built app and runs the demo and every file format inside it

## Help out

Snowmark is open source and contributions are welcome, code or not. Real DVR footage is what it needs most: see [CONTRIBUTING.md](CONTRIBUTING.md).

Released under the [MIT License](LICENSE).
