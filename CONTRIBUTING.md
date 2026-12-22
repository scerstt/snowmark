# Helping with Snowmark

You don't need to write code to help.

## Share footage

This is the most useful thing right now. The scoring was tuned on simulated interference, so it needs checking against real recordings. The best clips are:

- one flight recorded on two or more receivers at the same time
- short, 20 to 60 seconds, including both clean picture and breakup
- the original DVR files, not re-encoded or uploaded to a video site first

Open an issue with a link to the files and say what each one was recorded on. Tell us which source looked best to you, and whether Snowmark agreed. Only share footage you're happy to make public: OSD can show your home coordinates and callsign.

## Report a problem

Open an issue with the recorder or goggles used, the file type, and what you saw. If a score looks wrong, include a screenshot with **Show damage** switched on.

## Change the code

The README explains how the project is laid out and how to build it. Before opening a pull request:

1. If you changed anything in `engine/`, run `npm run engine` and include the regenerated `ui/js/engine.wasm.js`.
2. Run `node test/accuracy.js`, `node test/sync.js` and `node test/fairness.js`.
3. If you changed file reading or the app itself, run `npm run build` and then `node test/desktop.js`.

`test/accuracy.js` also compares the Rust engine with `test/reference.js`. If you mean to change how scoring works, change both and explain in the pull request what improved and how you checked it. Scores are only useful if they stay comparable, so scoring changes need evidence, ideally from real footage.

By contributing, you agree that your work is shared under the MIT License.
