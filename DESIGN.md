---
name: OMP Control Room
description: A dispatch list for coding sessions, on the web and on iPhone and iPad.
colors:
  white-sheet: "#ffffff"
  cloud-panel: "#f2f6fc"
  mist-hover: "#e9f0fa"
  mist-active: "#dce7f7"
  rule-line: "#dfe6f0"
  input-line: "#c9d4e4"
  ink-navy: "#14213a"
  ink-soft: "#31425e"
  slate-muted: "#50617a"
  slate-faint: "#596b84"
  cobalt: "#1855ce"
  on-cobalt: "#ffffff"
  cobalt-soft: "#1855ce17"
  cobalt-line: "#1855ce66"
  question-amber: "#945500"
  failure-crimson: "#c13043"
  activity-teal: "#007568"
  night-sheet: "#101722"
  night-panel: "#151f30"
  night-card: "#192437"
  night-raised: "#1e2a40"
  night-hover: "#213049"
  night-active: "#2b3d58"
  night-rule-line: "#28364b"
  night-input-line: "#394b67"
  night-ink: "#ecf2ff"
  night-ink-soft: "#d0ddf1"
  night-muted: "#a9bad1"
  night-faint: "#94a8c3"
  night-cobalt: "#86afff"
  night-on-cobalt: "#0b1931"
  night-cobalt-soft: "#82aaff20"
  night-cobalt-line: "#82aaff70"
  night-question-amber: "#ffc476"
  night-failure-crimson: "#ff8994"
  night-activity-teal: "#60d8bd"
typography:
  display:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.625rem"
    fontWeight: 650
    lineHeight: 1.25
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 600
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 650
    letterSpacing: "-0.015em"
  request-title:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: 1.45
    letterSpacing: "-0.012em"
  section:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 650
    letterSpacing: "-0.01em"
  row-title:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14.5px"
    fontWeight: 550
  body:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "-0.005em"
    fontFeature: "'ss01', 'cv11'"
  meta:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13.5px"
    fontWeight: 400
  age:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
  label:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 650
    lineHeight: 1.4
    letterSpacing: "0"
  status:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 600
  count:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 650
  shortcut:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "11px"
    fontWeight: 400
rounded:
  r-xs: "4px"
  r-sm: "6px"
  r-md: "8px"
  r-lg: "10px"
  r-xl: "14px"
  r-pill: "999px"
spacing:
  sp-1: "4px"
  sp-2: "8px"
  sp-3: "12px"
  sp-4: "16px"
  sp-5: "24px"
  sp-6: "32px"
components:
  button-primary:
    backgroundColor: "{colors.cobalt}"
    textColor: "{colors.on-cobalt}"
    rounded: "{rounded.r-md}"
    padding: "8px 13px"
  button-secondary:
    backgroundColor: "{colors.mist-hover}"
    textColor: "{colors.ink-navy}"
    rounded: "{rounded.r-md}"
    padding: "8px 13px"
  button-secondary-hover:
    backgroundColor: "{colors.mist-active}"
  button-ghost:
    textColor: "{colors.slate-muted}"
    rounded: "{rounded.r-md}"
    padding: "8px 13px"
  button-ghost-hover:
    backgroundColor: "{colors.mist-hover}"
    textColor: "{colors.ink-navy}"
  button-next:
    backgroundColor: "{colors.cobalt-soft}"
    rounded: "7px"
    padding: "5px 8px"
  inbox-link:
    textColor: "{colors.ink-soft}"
    rounded: "{rounded.r-md}"
    padding: "8px 12px"
    height: "38px"
  inbox-link-current:
    backgroundColor: "{colors.cobalt-soft}"
  attention-badge:
    backgroundColor: "{colors.cobalt}"
    textColor: "{colors.on-cobalt}"
    typography: "{typography.count}"
    rounded: "{rounded.r-pill}"
    padding: "1px 6px"
  search-field:
    backgroundColor: "{colors.white-sheet}"
    textColor: "{colors.ink-navy}"
    rounded: "{rounded.r-md}"
    padding: "7px 56px 7px 37px"
    height: "38px"
  view-button:
    textColor: "{colors.slate-muted}"
    rounded: "{rounded.r-md}"
    size: "38px"
  rail-row:
    textColor: "{colors.ink-navy}"
    rounded: "{rounded.r-sm}"
    padding: "6px 8px"
    height: "32px"
  rail-row-hover:
    backgroundColor: "{colors.mist-hover}"
  rail-row-current:
    backgroundColor: "{colors.mist-active}"
  request-row:
    backgroundColor: "{colors.white-sheet}"
    textColor: "{colors.ink-navy}"
    typography: "{typography.request-title}"
    rounded: "{rounded.r-xl}"
    padding: "16px 18px 16px 16px"
  request-action:
    backgroundColor: "{colors.white-sheet}"
    textColor: "{colors.ink-navy}"
    rounded: "{rounded.r-md}"
    padding: "0 14px"
    height: "36px"
  request-action-hover:
    backgroundColor: "{colors.mist-hover}"
  quiet-row:
    textColor: "{colors.ink-navy}"
    typography: "{typography.row-title}"
    padding: "0 18px 0 16px"
    height: "44px"
  quiet-row-hover:
    backgroundColor: "{colors.mist-hover}"
  composer:
    backgroundColor: "{colors.white-sheet}"
    textColor: "{colors.ink-navy}"
    rounded: "{rounded.r-xl}"
  question-option:
    backgroundColor: "{colors.white-sheet}"
    textColor: "{colors.ink-navy}"
    rounded: "{rounded.r-md}"
    padding: "8px 14px"
    height: "42px"
  question-option-selected:
    backgroundColor: "{colors.cobalt-soft}"
  menu:
    backgroundColor: "{colors.white-sheet}"
    rounded: "{rounded.r-lg}"
    padding: "4px"
  chip:
    textColor: "{colors.ink-navy}"
    rounded: "{rounded.r-pill}"
    padding: "6px 12px"
  tab-bar-item:
    textColor: "{colors.slate-muted}"
    height: "44px"
---

# Design System: OMP Control Room

## Overview

**Creative North Star: "The Dispatch List"**

Control Room reads like a departure board for coding sessions. The inbox lists what needs the user first, says what each session asks for, and puts the buttons that settle it in the row. Working and recent sessions follow as quiet single lines, and a message box docked under the list starts the next session.

The world is daylight cloud blue and white with navy ink, and a deep maritime slate at night. One cobalt accent carries action and selection. Amber, crimson and teal belong to session state. The palette is quiet so that a request for the user is the strongest thing on the screen.

The web and native clients share one palette and one set of request wordings, and each keeps its own platform manners. The browser has a persistent rail, keyboard shortcuts and Geist. iPhone and iPad have system tabs, a split view, swipe actions, SF Symbols and Dynamic Type.

**Key Characteristics:**

- Requests share one bordered box with hairlines between them; everything else is a one-line row.
- Every state has its own symbol and color, drawn the same in the rail and the inbox.
- The rail is the same on every page.
- A question and the message box under it are one piece.
- One cobalt accent on neutral blue surfaces.
- Compact by default, with a comfortable density the user can choose.

## Colors

Cool blue neutrals with one cobalt accent and three state colors. Every light color has a night counterpart, listed as light then night; the interface follows the system or the saved appearance.

### Primary

- **Cobalt** (#1855ce, night #86afff): primary buttons, links, the focus ring, the attention badge, and sessions that are ready for review or have new activity. Text on solid cobalt is white by day and deep navy (#0b1931) at night.
- **Cobalt Soft** (#1855ce17, night #82aaff20): the fill behind the current Inbox link, Next, a selected filter, a selected answer and the user's own messages.
- **Cobalt Line** (#1855ce66, night #82aaff70): the border of a recommended answer, the view chip, and Next on hover.
- **Question tint** (7% cobalt mixed into the card color): the background of a question, in the inbox and above the message box.

### Secondary

These three are state colors. They appear on state symbols, state words and the messages about them.

- **Question Amber** (#945500, night #ffc476): a session waiting for an answer, warnings, and the offline line in the inbox.
- **Failure Crimson** (#c13043, night #ff8994): failed sessions, errors, a lost connection and destructive menu items.
- **Activity Teal** (#007568, night #60d8bd): working and starting sessions, and a live connection.

### Neutral

- **White Sheet** (#ffffff, night #101722): the main reading surface.
- **Cloud Panel** (#f2f6fc, night #151f30): the rail and the tab bar.
- **Night Card** (#192437) and **Night Raised** (#1e2a40): search, request rows, the message box and answer options use the card; menus, dialogs and toasts use the raised surface. By day both are White Sheet.
- **Mist Hover** (#e9f0fa, night #213049) and **Mist Active** (#dce7f7, night #2b3d58): row and control hover, then the stronger step, which also marks the open session in the rail.
- **Rule Line** (#dfe6f0, night #28364b): dividers between rows and the edges between regions.
- **Input Line** (#c9d4e4, night #394b67): the edge of search, the request box and its buttons, the message box, answer options, menus and dialogs.
- **Ink Navy** (#14213a, night #ecf2ff) and **Ink Soft** (#31425e, night #d0ddf1): titles and body, then workspace names and finished sessions.
- **Slate Muted** (#50617a, night #a9bad1) and **Slate Faint** (#596b84, night #94a8c3): workspace, age and finished states, then placeholders.

### Named Rules

**The One Accent Rule.** Cobalt means "act here", "you are here" or "ready for you to look at". In the rail and the inbox, finished and idle sessions are slate, never cobalt.

**The State Owns Its Color Rule.** Amber is a question, crimson is a failure, teal is activity. A color keeps its meaning on every surface, including the native app.

**The Semantic Token Rule.** Components use role tokens (`--bg`, `--panel`, `--fg`, `--accent`, `--amber`; `OMPPalette` on Apple platforms), because the web also ships alternative themes and iOS ships OLED Black. A literal hex in a component breaks them.

## Typography

**Display and Body Font:** Geist, with system sans fallbacks. It is one variable family; weight and size do the ranking.
**Mono Font:** JetBrains Mono, with system monospace fallbacks, for key hints, paths and code.
**Native Font:** the Apple system font through Dynamic Type text styles.

### Hierarchy

- **Display** (650, 1.625rem, 1.25, -0.03em): the inbox title. It is 1.75rem when the inbox is 560px or narrower, and 1.25rem on a landscape phone.
- **Headline** (600, 20px, -0.02em): the empty inbox title.
- **Title** (650, 16px, -0.015em): the title of an open session or page in the top bar.
- **Request Title** (600, 16px, 1.45, -0.012em): what a session asks for, in the inbox (17px at 560px or narrower) and above the message box.
- **Section** (650, 15px, -0.01em): Needs you, Working and Recent, with the count beside them at weight 450. 16px at 560px or narrower.
- **Row Title** (550, 14.5px): the session name in a Working or Recent row, 16px at 560px or narrower. Finished and idle sessions use weight 450. Rail rows use the density size instead (13.5px compact, 14px comfortable).
- **Body** (400, 14px, 1.5, -0.005em): default text. The message box uses 14.5px.
- **Meta** (400, 13.5px): the current step and the workspace in a Working or Recent row.
- **Age** (400, 13px, tabular figures): how long ago an inbox row changed. Rail ages are 12px.
- **Label** (650, 13px, 1.4): workspace and group names in the rail.
- **Status** (600, 12px): the state word under a session title and on the second line of a rail row.
- **Count** (650, 12px, tabular figures): the attention badge.
- **Shortcut** (400, 11px, mono): key hints in menus. The hints on New session and search use Geist (500, 12px).

Native roles map to text styles: a request title is headline, a Working or Recent title is subheadline (semibold when unseen), metadata is caption, section labels are footnote semibold, and counts and ages are caption 2 with monospaced digits.

### Named Rules

**The Steady Figures Rule.** Counts and ages use tabular figures so a live update does not shift the column.

**The Sentence Case Rule.** Section and group labels are written in sentence case. Weight and space mark them as headers.

## Layout

The desktop web app is a two-column grid: a 300px rail that the user can resize (220 to 520px) or collapse, and the main surface. The inbox list and the start box under it share one centered column of up to 860px, with a gutter of at least 28px. The list scrolls and the start box stays in place. In a session on a desktop, the thread, the question and the message box share a column of `clamp(860px, 76vw, 1180px)`. New session forms use an 820px column.

A request row is a three-column grid: a 22px symbol, the text, and the age. Its buttons sit on their own line under the text. A Working or Recent row has five columns: symbol (22px), name, current step, workspace (128px) and age (44px, right-aligned). The inbox responds to its own width through container queries, so a wide rail and a small window behave the same:

- **Up to 720px:** the current step goes and the workspace column is 120px.
- **Up to 560px:** the gutter is 14px and a Working or Recent row takes two lines, with name and age above the workspace. The start box waits as one line until it is used.

At 820px and below, or on a short touch screen, the rail becomes a drawer up to 340px wide and a four-item tab bar appears at the bottom. On a landscape phone the tab bar becomes a 60px left rail. Inside a session the tab bar leaves and the header has a way back to the inbox. Safe-area insets are respected on every edge.

The shared spacing scale runs 4, 8, 12, 16, 24 and 32px, with small optical values between steps in dense controls. Compact is the default density. Comfortable raises rail row padding from 6 to 9px, Working and Recent rows from 44 to 52px, the top bar from 50 to 60px and the thread gap from 16 to 20px, and adds the second line to every rail row.

On iPhone the app uses system tabs. On iPad it uses a three-column split view: sidebar (ideal 260pt), list (ideal 360pt) and session detail. Lists use 12pt side insets.

### Named Rules

**The Attention First Rule.** The inbox runs Needs you, Working, Recent. Inside Needs you, questions come first, then failures, reviews and new activity.

**The Identity Survives Rule.** When space runs out, drop the current step, then button labels. Title, workspace, state and age stay.

**The 44 Rule.** Touch targets are at least 44 by 44, in pixels on the web and points on Apple platforms. A visually smaller control extends its hit area.

## Elevation & Depth

Resting surfaces are flat. Depth comes from tone: Cloud Panel beside White Sheet, with one-pixel lines between regions. Shadows mark things that float above the page, plus a faint one that seats the message box. Shadow color comes from a token per appearance.

**Shadow Vocabulary**

- **Composer** (`0 4px 14px -9px var(--shadow-side)`): the message box at rest. Phones, touch screens and slow links leave it out.
- **Menu** (`0 16px 48px -12px var(--shadow)`): menus and popovers.
- **Sheet** (`0 0 0 100vmax var(--scrim), 0 -10px 40px var(--shadow)`): a menu on a phone, with the page dimmed behind it.
- **Toast** (`0 10px 30px var(--shadow-toast)`): transient messages.
- **Dialog** (`0 20px 60px var(--shadow)`): modal cards over a dimmed page.
- **Focus halo** (`0 0 0 3px var(--accent-soft)`): search and message box focus, paired with a cobalt border.

### Named Rules

**The Floating Only Rule.** If an element moves with the page, separate it with tone or a line. The request box, list rows and section headings have no shadow.

## Shapes

Corners are gently rounded and grow with the size of the object: 4px for key hints and small marks, 6px for rail rows and menu items, 8px for buttons, fields, answer options and the Inbox link, 10px for menus and toasts, 14px for the request box, the question, the message box and dialogs. Small buttons use 7px. Pills are for attention badges, chips and tags. Native shapes use the same steps with continuous corners.

Requests join into one box: only its outer corners are rounded and a one-pixel rule divides the rows. Working and Recent rows are square-edged and full width, divided by the same rule. A question and the message box under it join the same way, with one divider between them.

Web icons are line drawings on a 24-unit grid, most with a 1.8 stroke and round joins, in the current text color. Native icons are SF Symbols. A project may carry its own color: on the web it tints the arrow beside the workspace name in the rail and a small rounded square beside its name elsewhere.

## Components

### Buttons

Compact and plain, with one filled button for the main action in a view.

- **Shape:** gently rounded (8px), 8px by 13px padding, semibold label (600). The small size is 5px by 10px with 7px corners and 12.5px text.
- **Primary:** solid cobalt with on-cobalt text. Hover brightens it by 7%. Disabled turns it neutral, with a Mist Hover fill and Slate Faint text.
- **Secondary:** Mist Hover fill with a Rule Line border; hover moves to Mist Active. Disabled is 55% opacity.
- **Ghost:** transparent with Slate Muted text; hover adds the Mist Hover fill and ink text.
- **Next:** Cobalt Soft fill with cobalt text mixed toward ink, the number of other sessions waiting, and an arrow. It is in the session header only while another session needs the user, and Alt+J does the same. Hover adds a Cobalt Line border. Phones show the number and the arrow.
- **Focus:** a 2px cobalt outline, offset by 2px.

### Request Row

The signature component. Every session that needs the user is a row in one box with an Input Line border and 14px corners.

- **Content:** the state symbol, what the session asks for, the session and workspace, a short note when the question has one, and the age. A failure adds its error to the second line.
- **Tint:** questions and plans use the question tint. Failures, reviews and new activity stay on the card color.
- **Actions:** up to four short choices, or Yes and No, answer in place. A question that also takes free text adds Other answer. A longer or multi-part question shows Answer, which opens the session. A plan shows Review plan, a failure Try again and Open, a review Review and Mark as done, and new activity Open.
- **Buttons:** 36px tall (44px on touch), 8px corners, card fill, Input Line border, 14px text at weight 550. Hover adds Mist Hover. A recommended choice has a Cobalt Line border, and the second action is a ghost button.
- **Opening:** the rest of the row opens the session. Hover turns the title cobalt, and the focus outline runs inside the row's edge.
- **None:** when other sessions exist but none needs the user, a bordered line says "Nothing needs you right now."

### Working and Recent Rows

One quiet line per session.

- **Content:** state symbol, name, current step, workspace, age. The step shows only when it says more than Working. Other states are named for screen readers and in the tooltip.
- **States:** hover fills with Mist Hover. The focus outline is inset by 2px so neighbors do not clip it.
- **Size:** 44px tall in compact and 52px in comfortable. Two lines and at least 58px when the inbox is 560px or narrower.
- **More:** each section shows 30 rows, then a full-width Show more button with the number left.

### State Symbols

One 17px line symbol per state, 15px in the rail. A question mark in a speech bubble is amber, a warning triangle is crimson, a checked page (ready for review) and an envelope (new activity) are cobalt, an open ring is teal and turns while the session works, and a check (done) and a clock (idle) are slate.

### Start Box

A message box docked under the inbox list. It holds the message, then the + menu, the workspace picker, the model, the approval mode, Enhance and a primary Start button. A tag shows when the session will run in a worktree or folder copy, with a line under the box that says where it works. On a phone it is one line until it is focused or holds a draft. Without a readable workspace it is absent.

### Navigation

- **Rail:** Cloud Panel with a right-hand rule, the same on every page. From the top: brand and the collapse button, New session, Inbox with its badge, one search field with the view menu beside it, the sessions, then links to Settings, Tools, Spend and Screen, and the connection menu.
- **Sessions:** grouped by workspace. Each workspace lists its pinned, working, waiting and open sessions and its five latest others; a button under them shows the older ones. A row is a state symbol, name and age, 32px tall. Comfortable density and grouping by status add a second line with the state word. The open session has a Mist Active fill and a semibold name.
- **View menu:** search inside messages, then Show, Engine, Group by (Workspace or Status) and Density. While a filter is on, its button turns cobalt and a chip under the search field names the filter and clears it.
- **Connection menu:** a dot and a word (Connected, Not reachable) open Theme, Formula size, Keyboard shortcuts, Commands and workspaces, and Disconnect this device.
- **Current page:** `aria-current` on every link. The Inbox link has a Cobalt Soft fill with cobalt text; the page links at the bottom have a Mist Hover fill with cobalt text.
- **Tab bar:** Inbox, Sessions, Screen and More, with 20px icons over 11px labels on Cloud Panel. The current tab has ink text and a cobalt icon. The Inbox badge is ringed in the panel color. The bar is absent inside a session and while the keyboard is in use. Sessions opens the drawer, which has New session, search and the session list.
- **iPhone and iPad:** system tabs and sidebar, tinted cobalt. The current sidebar row has an 8pt Cobalt Soft fill.

### Session Header

The title sits over one line with the state in its color, the workspace and the engine. Next and a More (⋯) button are on the right, with a primary Mark as done when the work is ready for review. On phones a back arrow leads to the inbox, the engine moves into the menu, and the empty message box offers Done.

The session menu opens with the folder, model, usage and cost it has. Common actions follow in the open, then named groups that unfold in place: Conversation, Folder and git, Continue elsewhere, Share and stats, Model and options. Remove from panel is crimson.

### Inputs

- **Fields:** 8px radius, one-pixel border, 13px text; search uses the card surface and 14px text. On touch devices the text is 16px, which stops iOS from zooming. Focus turns the border cobalt; search also gets the focus halo.
- **Paths:** folder paths are set in mono.
- **Message box:** 14px radius on the card surface with an Input Line border. The border turns cobalt with a halo while anything inside has focus. Its controls are borderless and 34px tall (44px on touch): + and the model and approval mode on the left, Enhance and the filled button on the right.
- **Phone reply:** the message and its action share one row, and a toggle opens the other controls while a turn runs.
- **Enhance as:** a select inside the + menu, 32px tall (44px on touch), 8px radius, a Rule Line border and a line chevron. Hover turns the border cobalt. Forced-colors mode restores the system control.

### The + Menu

What a message can carry and how it runs, up to 380px wide, opening upward over the conversation. In a session it has Attach files, Commit, chips for live voice, the advisor and fast mode when the engine has them, and Enhance as. In the start box it opens with the engine picker and adds Launch options, Advisor and the isolated worktree or folder copy. A chip that is on moves out into the message box.

### Question

A pending question sits on the message box as one piece: the question tint above, the card surface below, one Input Line border around both and one divider between them. The panel has rounded top corners and the message box keeps the bottom ones.

- **Head:** the amber question symbol, the question, and a ghost Cancel button.
- **Options:** full-width cards at least 42px tall, 8px corners, Input Line border, with an optional description. The first question's options carry the number key that picks them. Hover has a cobalt border and a 6% cobalt fill; the selected option has a cobalt border and Cobalt Soft fill. A recommended one has a Cobalt Line border and the word Recommended.
- **Typed answers:** when free text is allowed, the message box takes it and its filled button reads Answer.
- **Several questions:** a question with several parts or multiple choice becomes a form with one Submit button, and the message box sends a message.

### Chips

Pill outlines (6px by 12px, 13px text) for quick choices such as folders and drives. Hover turns the border cobalt and adds Mist Hover; the selected chip has a cobalt border and Cobalt Soft fill.

### Menus, Dialogs and Toasts

Raised surface, Input Line border and the matching shadow. Menus have 4px inner padding and 6px item corners. On phones menus rise from the bottom edge as sheets with 14px top corners and a short handle. Toasts use a crimson or amber border and text for errors and warnings, and can carry one bold cobalt action. Surfaces enter with a short fade and slight movement (160ms, `cubic-bezier(.2, .8, .2, 1)`).

### Empty, Offline and Read-only States

- **Empty:** a new install offers a folder field, Open and a link to browse folders. A read-only viewer is told that sessions will appear when they start on the host.
- **Offline:** the inbox keeps its rows under an amber line, "Companion offline. Reconnecting…". Buttons that change a session, and Start, are disabled; buttons that only open one still work. The connection dot turns crimson beside Not reachable.
- **Read-only:** New session, the page links, the start box, the message box, the session menu and every request button are absent. A question keeps its options as plain outlined lines in a box of its own, with nothing to press. The connection menu reads "Connected, read-only" and the session header says Read-only.

### Native Inbox Rows

Needs you rows share a bordered group with 14pt corners. The state symbol leads, then the request, the session and workspace, and the age; a question has a light cobalt tint. The buttons use the wording of the web and are absent on a read-only device. Working and Recent rows are the title over the current step and workspace. At accessibility text sizes titles wrap and the age moves to its own line. The running symbol pulses unless Reduce Motion is on. Swipe actions hold pin, stop, archive, hide, rename and delete.

A field docked under the list starts a session. Its workspace menu, options button and Start appear once it is in use.

### Native Queue Control

A segmented control with four queues: All, Needs you, Working and Recent. The selected segment has a Cobalt Soft fill (6pt radius) with cobalt text. It scrolls sideways when large text does not fit and gives selection haptics. An empty queue offers Show All Sessions.

## Do's and Don'ts

### Do:

- **Do** settle a request in its row when the answer is short, and let the rest of the row open the session.
- **Do** give every state its own symbol, so color is never the only signal.
- **Do** keep workspace and age visible in the inbox at every width, down to 320px.
- **Do** use the role tokens so light, night, alternative themes and OLED Black all work.
- **Do** keep 44 by 44 touch targets, including on controls that look smaller.
- **Do** size inbox layouts by container width (720 and 560px), not by the window.
- **Do** use Dynamic Type styles, SF Symbols and system navigation on iPhone and iPad.
- **Do** keep transitions near 160ms and honor Reduce Motion.

### Don't:

- **Don't** turn the inbox into statistic tiles or a grid of cards.
- **Don't** use amber, crimson or teal as decoration.
- **Don't** put a shadow on a list row, the request box or a section heading.
- **Don't** imply that opening a row approves or completes the work.
- **Don't** let a search or a focused project hide a request from the web inbox.
- **Don't** hide a control from touch users behind hover.
- **Don't** set body or metadata text below Slate Faint contrast (#596b84 on #ffffff, 5.4:1).
