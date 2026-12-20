<!-- Copyright © The Daybrite Project
     SPDX-License-Identifier: MPL-2.0 -->

# Document Editor demo

Run these commands from this directory with Day and the chosen platform SDK installed.

```sh
day doctor
day launch -t macos-appkit
day launch -t macos-appkit --script dayscript/demo.yaml --themes light,dark
```

Replace the target with any entry from [Day.toml](Day.toml). The application
opens the bundled Rust example. Edits are temporary.

| Platform | Day targets | Browser requirement |
| --- | --- | --- |
| macOS | `macos-appkit`, `macos-gtk`, `macos-qt` | System WebKit or Qt WebEngineWidgets |
| iOS | `ios-uikit` | WKWebView on device or simulator |
| Android | `android-material` | Current Android System WebView |
| HarmonyOS | `harmony-arkui` | ArkWeb |
| Linux | `linux-gtk`, `linux-qt` | WebKitGTK 6 or Qt WebEngineWidgets |
| Windows | `windows-winui` | WebView2 Runtime |
| Browser | `web-dom` | Same-origin iframe and JavaScript |

Select **+ Cursor** and type to edit two lines. Use **Undo** and **Redo** to
reverse and repeat the edit. **Actions** opens the same menu as Shift+F10 or
right-click. **Go to main function** searches the synchronized Rust document
and moves the editor to the matching line. The status bar shows the primary
position, cursor count and UTF-8 byte length.

The English [walkthrough](dayscript/demo.yaml) waits for the actual editor,
checks the scroll area and custom highlighting, adds a cursor, opens the menu,
duplicates lines and checks undo and redo. It writes screenshots under
`build/day/screenshots/`. See the [piece README](../README.md) for the browser
tests, large-file benchmark, accessibility checklist and current limitations.

For a scripted web run, install Playwright in the sibling web directory as
described in the piece README. Run the following from `demo/`.

```sh
DAY_WEB_DRIVER="node $(day web driver)" \
DAY_WEB_DRIVER_PLAYWRIGHT="$PWD/../web" \
DAY_WEB_DRIVER_BROWSER=chromium \
day launch -t web-dom --script dayscript/demo.yaml
```

## Privacy

The demo edits a bundled sample in memory. It has no accounts, analytics,
remote editor service or automatic uploads. Edits are lost when you close
the demo. The system keyboard and clipboard follow your device settings.

## Extension pack

The demo registers `resource/assets/extensions.zip` through Day's generated
accessor. It contains Rust and JavaScript language data plus the Day palettes
from `day-document-editor-extensions/demo.zip`. The demo starts in Rust with
the system light or dark palette. See the [component guide](../README.md)
for switching modes and building a custom registry.

Day palettes © The Daybrite Project, SPDX-License-Identifier: CC-BY-SA-4.0.
Microsoft VS Code data and upstream grammar authors retain their licenses.
See `SOURCE.txt`, `LICENSE.txt`, `ThirdPartyNotices.txt` and the per-extension
`cgmanifest.json` files inside the archive.
