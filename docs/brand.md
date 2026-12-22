# Brand

## Logo

The logo is a white sun made of square pixels over a blurred, grainy crop of sunset clouds. The sun is solid at the top right and breaks up toward the bottom left. Ash chose it on 2026-12-05 and made the sun 26% bigger on 2026-12-08, so it is 72% of the icon's width.

Files:

- `assets/icon.svg`: the logo as a small SVG. The README shows it, and T3 Code shows it as this project's icon. It keeps the big logo's fine grid at every size, so it is not sharp below 64 px.
- `assets/logo/ciel-logo.png`: the logo at 1024 px with rounded corners. Make app icons of 64 px and larger from this file.
- `assets/logo/ciel-logo-16.png`, `-20`, `-24`, `-30`, `-32`, `-36`, `-40`, `-48`, `-60`: the logo for small icons. Use the file that matches the icon's size, and do not scale it. A 2x screen gets the file of double the size where one exists. 20, 30, 36, 40, and 60 px are the sizes Windows asks for at higher display scaling.
- `assets/logo/ciel-logo.ico`: the desktop app's Windows icon. It holds every small file and 64, 96, 128, and 256 px copies of the big logo.
- `assets/logo/ciel-logo-macos.png`: the desktop app's macOS icon, the big logo at 824 px centered on a clear 1024 px canvas, the size macOS expects an app icon to fill.
- `apps/web/public/`: the web app's icons. `favicon.ico` holds the 16, 24, 32, and 48 px small files, `favicon-32x32.png` is the 32 px file, and `apple-touch-icon.png` (180 px), `icon-192x192.png`, and `icon-512x512.png` are the big logo shrunk.
- `apps/web/src/components/T3AppIcon.tsx` shows the logo in the web app from the small files, and `T3Wordmark.tsx` shows it at 16 px followed by the name Ciel in text. The files keep T3 Code's names so its fixes port as diffs.
- `assets/logo/ciel-sun.svg` and `ciel-sun.png`: the sun alone on a transparent background, in the same place as in the logo. The SVG takes the surrounding text color when its markup is placed inline in a page, and is black when loaded as an image file. The PNG is white at 1024 px.
- `apps/web/src/components/onboarding/WelcomeSky.tsx` draws the Welcome page's panel: the logo's sky in CSS gradients and grain, and the sun read square by square from `ciel-sun.svg`, so a new sun shows there without changes. The sky stays grey and the sun faint until an agent is ready.
- `assets/logo/ciel-sun-13.svg`, `ciel-sun-19.svg`, and their `@2x` files: the sun alone on a 13 px and a 19 px square. `apps/web/src/components/CielSunIcon.tsx` shows either one in the text color. The web app's sidebar shows the 19 px sun before the name Ciel, and the conversation shows the 13 px sun as the icon of Ciel's own tool calls and of the row for a thread an agent created. Each plain file has 1 square per CSS pixel. A 2x screen gets the `@2x` file, drawn on a grid twice as fine with 1 square per screen pixel.
- `assets/logo/ciel-sun-live.svg`: an animated sun, half dithered away, whose edge pixels blink on a 2.4 s loop. A pull request viewer mockup used it for "checks running". Ash kept it for later use as a loading or in-progress icon. It is a 15 by 15 grid that takes the surrounding text color when placed inline, and it stays still when the system asks for reduced motion. `make-logo.py` does not draw it.
- `assets/logo/sky-crop.png`: the piece of the photo behind the sun, before blur and grain.
- `assets/logo/make-logo.py`: draws every logo and icon file above from the crop. Its header says how to run it.
- `assets/logo/sidebar-sky.jpg`: a wide band of the photo, blurred to remove its own grain and compression noise, with even film grain added back, behind the web app's sidebar header, where it fades out toward the bottom. The sidebar stops at 384 px wide, the band's width, so the band never scales up. The Appearance setting "Sidebar corner" picks it, the chat background, or nothing, and a chat background shown behind the sidebar replaces either art. `assets/logo/make-sidebar-sky.py` downloads the full photo and cuts the band from it.
- `apps/desktop/resources/dmg/dmg-background-*.svg`: the macOS installer backgrounds. Each embeds `ciel-logo-48.png` as base64, so after a logo change, embed the new file again.

To change the logo, change the script and run it. Do not edit the logo files by hand.

The big logo is drawn on a grid of 64 by 64 squares. An icon under 64 px has too few screen pixels to show them, and a shrunk copy turns the sun into a smooth shaded ball. Each small file has its own sun instead, drawn on a grid where 1 square is 1 screen pixel. Its pattern differs from the big logo's. Ash chose this over softening the sun's outline with partly see-through pixels.

## Alternatives

Ash kept 2 other versions of the big logo on 2026-12-06. Nothing uses them. Both have the same sun as the logo, at 1024 px with rounded corners.

- `assets/logo/alternatives/ciel-logo-no-grain.png`: the sky without film grain. To draw it again, set `GRAIN` to 0 in the script.
- `assets/logo/alternatives/ciel-logo-black.png`: a black background in place of the sky. To draw it again, replace the script's `bg` with a black image of the same size.

The script does not write these 2 files, so a logo change leaves them as they are.

## Send button

In a new thread's composer, the send button shows the logo's sunset sky behind its icon, as 3 SVG gradients in `apps/web/src/components/chat/SendButtonSkyArt.tsx`, on every build and with every Appearance setting. The colors are sampled from the blurred sky crop. The sky has no sun and no grain, because the white icon sits where the sun would be and grain does not show at 32 px. Ash chose it on 2026-12-09 over the photo itself.

With the Ciel theme, a disabled sky button shows the sky in grayscale at full strength, so it reads as off and still stands out from the composer. While a message sends, the button keeps the colored sky at 64% opacity.

A thread with messages has a one-row composer bar instead, which Ash settled on 2026-12-19. Its send button is a white disc, `#f2f2f2` with a `#1e1e1e` arrow, at 55% opacity while there is nothing to send. While the thread runs, the disc shows a dark square for Stop. Behind the dictation and send buttons sits a grainy glow, `ComposerGlow.tsx` in the same folder, styled under `[data-composer-glow]` in `apps/web/src/index.css`:

- A 240 by 100 px layer in the bar's bottom right corner, clipped by the bar's 18 px radius. Its fill is a radial gradient from `#c97163` through `#b8665f` and `#a97375` to `#8a7a84`, with fractal noise over it in overlay blend at 55%.
- Its shape is an alpha mask the browser paints once per page load on a canvas: `smoothstep(0.02, 0.9, 1 - hypot((dx - 30) / 104, (dy - 26) / 60) + (noise - 0.5) * 0.5)`, where `dx` and `dy` are distances from the bar's right and bottom edges and `noise` is 2-octave value noise with 44 px and 20 px cells, weighted 3 to 1.
- It is gray at 70% while the bar is empty, and in color at 74% once there is something to send or the thread runs. While the thread runs, a larger copy (radii 158 and 84) fades in and out over 2.8 s, and stays at 50% with reduced motion.

The model control sits under the bar without a fill. In dark mode it carries a drop shadow, and over a background image its text turns white and a feathered blur behind it hides messages scrolling under it, in place of the page-colored glass that would show as a band. A plugin that replaces `composer.controls` keeps the card with its own controls row.

## Chat background

Settings > Backgrounds lets a user put their own image behind the conversation and the composer, with a separate image for dark and for light mode. A mode without its own image shows the other mode's.

- `apps/web/src/chatBackground/chatBackgroundImages.ts` keeps the image files in the browser's IndexedDB, in the database `ciel-chat-backgrounds`, so they stay on the device they were picked on.
- Each image has a position: the point of the image, in percent of its width and height, that stays in view when the window crops it. Dragging a preview in Settings, or pressing the arrow keys on it, moves the image. The position is saved next to the file and goes back to the center when the image is replaced.
- `ChatBackdrop.tsx` in the same folder draws the image fixed behind the whole window. The thread's page covers it with the theme's canvas color at the Dimming setting's strength (70% by default), which keeps text readable in both modes with any theme. Rules in `apps/web/src/index.css` clear the fills of the chat surfaces marked `data-chat-backdrop-surface`.
- `chatBackgroundBoot.ts` in the same folder keeps a preview of each image in `localStorage`: a WebP of at most 1600 px a side, made smaller until its data URL fits 400,000 characters. The record also holds the image's position and the file's size and modification time. The splash stays plain. The app starts from the preview in its first frame and draws the file once IndexedDB has returned it. It draws an opaque image over its preview, so no frame is without the image, and a see-through image in place of its preview. An animated image counts as see-through, since only its first frame is checked. A window writes the record, and a moved image's position, only while the file it shows is still the saved one. A window left open on an image that another window replaced or removed writes nothing and switches to what is saved. An image without a matching preview shows once its file is read, and gets its preview then. That is an image saved before previews existed, one whose file another window replaced, and one whose preview did not fit.
- The sidebar is solid by default. With "Show behind the sidebar" on, it is a frosted pane over the same image: its own color at the Dimming strength over a 40 px blur. While a background is set, the sidebar has no border, so its edge is where it meets the chat.
- With the Appearance setting "Sidebar corner" on "Background" and "Show behind the sidebar" off, `SidebarBackgroundCorner` in `apps/web/src/components/sidebar/SidebarSky.tsx` draws the image where the sunset sky would be, lined up with the backdrop and fading out like the sky, so the top of the sidebar looks see-through. It works in the narrow-window sidebar too. The name and the sidebar toggle get a halo in the sidebar's color, the `sidebar-corner-halo` utility in `index.css`, so they stay readable on any image. "Show behind the sidebar" overrides the corner.
- The thread's top bar shows the image unblurred. Each breadcrumb item has a 6 px blur behind its text, 2 rem tall and feathered over 0.5 rem at every edge.
- With "Center blur" on, the Blur setting applies only to a lane behind the message column and the composer, and the rest of the image stays sharp. The lane is a `::before` layer on the chat canvas in `index.css`. It uses the column's own layout variables, so it follows the column, and it fades out over the 3 rem gutter on each side of the column. A new thread with no messages has no lane, and the strip under its composer drops the glass it uses to hide scrolling messages. Turning the switch on with Blur at 0 sets Blur to 16 px.
- Panels beside the chat, Settings and the other pages keep their solid backgrounds.

## Photo

The sky is a crop of a photo by Jason Leung on Unsplash, photo ID `iBZEei_i0WU`. The Unsplash License allows use in a shipped product without credit.

## Theme

Ciel follows the system appearance by default. In dark mode the sidebar is `#161616`, the chat canvas is `#1e1e1e` and cards are `#292929`. The sunset coral `#e8806f` marks actions and focus, with dark text on filled buttons. Light mode uses a `#eeeeee` sidebar, a `#f8f8f8` canvas, white cards and a deeper coral `#ad402e`.

Borders sit one small step above the surface they edge (`#303030` in dark mode, `#e2e2e2` in light), so fills, not lines, separate panels. Section cards carry a `data-section-card` attribute, and Ciel puts a soft shadow under each one. Ciel is the only built-in theme, and a light, dark or system choice with no theme named uses its colors.

Theme swatches in Settings > Appearance have a 1 px edge drawn over their colors, white at 24% in dark mode and black at 10% in light, so a swatch close to its card's color keeps its outline.
