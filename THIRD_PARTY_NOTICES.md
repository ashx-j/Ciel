# Third-party notices

Ciel contains source code copied from T3 Code.

- Source: https://github.com/pingdotgg/t3code
- Version: tag `v0.1.12`, commit `ca81b7b97a1c4b91e5ac25768d0f6629f37732fd`
- Ciel is unofficial. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

The copied code is under this license:

```
MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Code inside the copy that T3 Code took from others

The desktop app and its UI (`apps/desktop`, `apps/web`) came from the same T3 Code version. They contain code from other projects, each under its own license:

| Code                                                           | Path                                                             | License                                                                        |
| -------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Ghostty's terminal headers and the WebAssembly built from them | `native/libghostty-vt/`, `apps/web/src/terminal/ghostty/vendor/` | MIT, `native/libghostty-vt/LICENSE`                                            |
| The Nerd Font symbols the terminal draws with                  | `apps/web/src/terminal/ghostty/fonts/`                           | MIT, `apps/web/src/terminal/ghostty/fonts/LICENSE`                             |
| opencode's office file viewers                                 | `apps/web/src/components/files/office/`                          | MIT, `apps/web/src/components/files/office/LICENSE.opencode`                   |
| T3's fork of `@pierre/words`                                   | `apps/web/deps/pierre-words-*.tgz`                               | Apache-2.0, `LICENSE.md` and `NOTICE.md` inside the tarball                    |
| The Apple Speech engine, adapted from `@react-native-ai/apple` | `native/apple-speech/`                                           | MIT, notice in `third-party-licenses.config.json`                              |
| Ionic's software keyboard handling                             | `apps/web/src/lib/softwareKeyboard.ts`                           | MIT, credited in the file                                                      |
| Pierre VS Code Icons 0.0.10                                    | `apps/web/src/pierre-icons.ts`                                   | MIT, credited in the file. T3 Code ships no full license text for them either. |
| Notification sounds and KaTeX fonts                            | `apps/web`                                                       | CC0 and OFL, notices in `third-party-licenses.config.json`                     |

## Code Ciel took from others

| Code                                                                        | Path                                                                                                                     | License                                           |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| 7 pull request and issue icons from GitHub's Octicons 19.15.0, as path data | `apps/web/src/components/pullRequest/PullRequestStateOcticon.tsx`, `apps/web/src/components/issue/IssueStateOcticon.tsx` | MIT, notice in `third-party-licenses.config.json` |

The settings page "Open source licenses" lists the npm packages the UI ships with and the notices in `third-party-licenses.config.json`. That file and `third-party-licenses/spdx/` feed it.
