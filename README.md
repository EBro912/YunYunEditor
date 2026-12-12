# YunYunEditor

[Editor Link](https://ebro912.github.io/YunYunEditor/) | [Discord Server](https://discord.gg/qHD7xeWHUU)

A web-based visual chart editor for [YunYunLoader](https://github.com/EBro912/YunYunLoader/) mods. Runs entirely in the browser; no ads, no accounts, completely free. Your changes are automatically saved locally, and you can save up to 20 drafts of songs you're working on. When finished, easily export your progress to a YunYunLoader ready mod in a single click!

*Disclaimer: This project contains AI-generated code.*

## Usage

1. Click the 'New' button to start a new song, or drag and drop a YunYunLoader mod `.zip` anywhere in the window or click **Import .zip** to start from an existing mod.
2. To swap the audio track, click **Import audio** (or drop a `.ogg` file anywhere). The filename in `song.json`'s `Audio` field is updated automatically.
3. Fill in the song metadata in the **Song** panel. **List Artist** is required and appears under the song title in the in-game song list. You can optionally pick an **Icon** image in `.png` or `.jpg` format, recommended 180×80 but any size is accepted. **Preview start** sets where the in-game song preview begins, in seconds — type a value or click **Set from playhead** (requires YunYunLoader 1.5.0 or newer; leave it at 0 to preview from the start).
4. Click the '+ Level' button to add a new level to your song. 
5. Select a tool from **Tools** section and click on the track to add notes to the song. You can select and drag existing notes around by clicking on them once placed, or drag on empty space with the Select tool to box-select many notes at once (hold `Shift` to add to the selection). The **Note Counts** panel tracks how many notes of each type you've placed. You can also add events such as BPM changes, Time Signature changes, and Phase changes using the **Events** section — the **Detect BPM** button there estimates the song's tempo from the loaded audio.
6. Save your progress as a draft in the **Drafts** panel. You can then come back later and load a draft to resume your work.
7. **Export** automatically creates a YunYunLoader-ready ZIP file, ready to extract into the `Songs/` directory.

### Shortcuts

| Key                              | Action                                  |
|----------------------------------|-----------------------------------------|
| `Space`                          | Play / pause                            |
| `Home` / `End`                   | Seek to start / end                     |
| `1` / `2` / `3` / `4`            | Single / Hold / Rush / Eraser tool      |
| `V`                              | Select tool                             |
| `S` / `D` / `K` / `L`            | Place note in lane 2 / 3 / 4 / 5 at playhead |
| `[` / `]`                        | Coarser / finer snap division           |
| `Ctrl+Z` / `Ctrl+Shift+Z`        | Undo / redo                             |
| `Ctrl+S`                         | Force autosave                          |
| `Ctrl+E`                         | Open Export dialog                      |
| `Ctrl+O`                         | Import .zip                             |
| `Ctrl+A`                         | Select all notes                        |
| `Ctrl+C` / `Ctrl+V`              | Copy / paste selection                  |
| `Delete`                         | Remove selected notes                   |
| `Esc`                            | Cancel drag / close dialog              |
| `,` / `.`                        | Nudge selection by snap unit            |
| `<` / `>`                        | Nudge selection by a beat               |
| `?`                              | Show full keybinds list                 |


## Running Locally

The editor can be run locally by following these steps: 

1. Clone the repository.
2. Install `npm` and `nodejs` if you have not already.
3. 
```bash
npm install
npm run dev      # run a dev build on http://localhost:5173
npm run build    # builds static files in ./dist/
npm run preview  # run a preview build on http://localhost:4173
```
## Potential Features
These are features and/or stretch goals that may make it into future versions of the editor. If you don't see something here you would like added, feel free to open an **Issue**:
- Built-in conversion of audio files to .ogg
- Importing maps from similar games (osu! mania, DDR, Beatmania, etc.)
- Playable chart in-editor with scoring (or at least an auto mode)

## Issues
If you run into an issue using the editor, feel free to open an issue in the **Issues** tab. Make sure to be as detailed as possible in your report; include the steps you took to reproduce the error, any relevant log output or errors, as well as screenshots and/or videos of the issue occuring. Check the issues tab before creating a new one to see if another user has already reported your issue.

## Contributing
If you would like to contribute to the editor, simply clone the repository, make your changes, and open a **Pull Request** explaining your changes and why the change is necessary. Make sure to follow the steps from the **Running Locally** section in order to set up your development environment after cloning.
