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
    fontSize: "1.875rem"
    fontWeight: 650
    lineHeight: 1.25
    letterSpacing: "-0.035em"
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
  row-title:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 570
    lineHeight: 1.4
    letterSpacing: "-0.012em"
  body:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "-0.005em"
    fontFeature: "'ss01', 'cv11'"
  status:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13.5px"
    fontWeight: 500
  meta:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
  label:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 650
  count:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 600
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
  button-review-next:
    backgroundColor: "{colors.cobalt-soft}"
    textColor: "{colors.cobalt}"
    rounded: "{rounded.r-md}"
    padding: "8px 13px"
  inbox-link:
    textColor: "{colors.ink-soft}"
    rounded: "{rounded.r-md}"
    padding: "8px 12px"
    height: "38px"
  inbox-link-current:
    backgroundColor: "{colors.cobalt-soft}"
    textColor: "{colors.cobalt}"
  attention-badge:
    backgroundColor: "{colors.cobalt}"
    textColor: "{colors.on-cobalt}"
    rounded: "{rounded.r-pill}"
    padding: "1px 7px"
  search-field:
    backgroundColor: "{colors.white-sheet}"
    textColor: "{colors.ink-navy}"
    rounded: "{rounded.r-md}"
    padding: "7px 38px 7px 33px"
  queue-filter:
    textColor: "{colors.slate-muted}"
    padding: "0 2px"
    height: "46px"
  queue-filter-selected:
    textColor: "{colors.cobalt}"
  queue-header:
    backgroundColor: "{colors.cloud-panel}"
    textColor: "{colors.ink-soft}"
    typography: "{typography.label}"
    rounded: "{rounded.r-sm}"
    padding: "8px 12px"
  inbox-row:
    textColor: "{colors.ink-navy}"
    typography: "{typography.row-title}"
    padding: "11px 12px"
  inbox-row-hover:
    backgroundColor: "{colors.mist-hover}"
    textColor: "{colors.cobalt}"
  question-option:
    backgroundColor: "{colors.white-sheet}"
    textColor: "{colors.ink-navy}"
    rounded: "{rounded.r-md}"
    padding: "8px 11px"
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

Control Room reads like a departure board for coding sessions. Each conversation is one row, and every row answers the same questions in the same places: what it is, which project it belongs to, what state it is in, and how long ago it changed. The list is the product. Statistics, launch controls and decoration stay out of its way.

The world is daylight cloud blue and white with navy ink, and a deep maritime slate at night. One cobalt accent carries action and selection. Amber, crimson and teal belong to session state. The palette is quiet so that a request for the user is the strongest thing on the screen.

The web and native clients share one palette and one status vocabulary, and each keeps its own platform manners. The browser has a persistent rail, keyboard shortcuts and Geist. iPhone and iPad have system tabs, a split view, swipe actions, SF Symbols and Dynamic Type.

**Key Characteristics:**

- Rows separated by hairlines, grouped under tinted queue headers.
- Status is a symbol and a word in one color, in a fixed column on wide layouts.
- Project and age stay visible at every width; the model name gives way first.
- One cobalt accent on neutral blue surfaces.
- Compact by default, with a comfortable density the user can choose.

## Colors

Cool blue neutrals with one cobalt accent and three state colors. Every light color has a night counterpart, listed as light then night; the interface follows the system or the saved appearance.

### Primary

- **Cobalt** (#1855ce, night #86afff): primary buttons, links, selection, the focus ring, the attention badge, and sessions that are ready for review or have new activity. Text on solid cobalt is white by day and deep navy (#0b1931) at night.
- **Cobalt Soft** (#1855ce17, night #82aaff20): the fill behind the current page, the selected row, the selected count and Review next.
- **Cobalt Line** (#1855ce66, night #82aaff70): the border of an accented control on hover or when active.

### Secondary

These three are state colors. They appear on status symbols, status words and the messages about them.

- **Question Amber** (#945500, night #ffc476): a session waiting for an answer, warnings, and the offline notice.
- **Failure Crimson** (#c13043, night #ff8994): failed sessions, errors and destructive menu items.
- **Activity Teal** (#007568, night #60d8bd): working and starting sessions, and a live connection.

### Neutral

- **White Sheet** (#ffffff, night #101722): the main reading surface.
- **Cloud Panel** (#f2f6fc, night #151f30): the rail, the tab bar, queue headers, count backgrounds and the question panel.
- **Night Card** (#192437) and **Night Raised** (#1e2a40): search, composer and options use the card; menus, dialogs and toasts use the raised surface. By day both are White Sheet.
- **Mist Hover** (#e9f0fa, night #213049) and **Mist Active** (#dce7f7, night #2b3d58): row and control hover, then the pressed or stronger step.
- **Rule Line** (#dfe6f0, night #28364b): row dividers and the edges between regions.
- **Input Line** (#c9d4e4, night #394b67): the edge of search, the composer, the question panel, menus and dialogs.
- **Ink Navy** (#14213a, night #ecf2ff) and **Ink Soft** (#31425e, night #d0ddf1): titles and body, then supporting headings.
- **Slate Muted** (#50617a, night #a9bad1) and **Slate Faint** (#596b84, night #94a8c3): project, model, age and finished states, then placeholders and rail timestamps.

### Named Rules

**The One Accent Rule.** Cobalt means "act here", "you are here" or "ready for you to look at". Finished and idle sessions are slate, never cobalt.

**The State Owns Its Color Rule.** Amber is a question, crimson is a failure, teal is activity. A color keeps its meaning on every surface, including the native app.

**The Semantic Token Rule.** Components use role tokens (`--bg`, `--panel`, `--fg`, `--accent`, `--amber`; `OMPPalette` on Apple platforms), because the web also ships alternative themes and iOS ships OLED Black. A literal hex in a component breaks them.

## Typography

**Display and Body Font:** Geist, with system sans fallbacks. It is one variable family; weight and size do the ranking.
**Mono Font:** JetBrains Mono, with system monospace fallbacks, for shortcuts, paths and code.
**Native Font:** the Apple system font through Dynamic Type text styles.

### Hierarchy

- **Display** (650, 1.875rem, 1.25, -0.035em): the inbox title. It steps down to 1.5rem, 1.375rem and 1.25rem as the inbox narrows.
- **Headline** (600, 20px, -0.02em): empty-state titles.
- **Title** (650, 16px, -0.015em): the title of an open session or page in the top bar.
- **Row Title** (570, 15px, 1.4, -0.012em): the session name in the inbox. Rail rows use the density size instead (13.5px compact, 14px comfortable).
- **Body** (400, 14px, 1.5, -0.005em): default text.
- **Status** (500, 13.5px): the state label in a row, 12.5px on narrow layouts.
- **Meta** (400, 13px): project, model and age, with project and age at 12.5px on narrow layouts.
- **Label** (650, 13px): queue headers, in sentence case.
- **Count** (600, 12px, tabular figures): filter counts.
- **Shortcut** (400, 11px, mono): key hints inside controls.

Native roles map to text styles: row title is subheadline medium (semibold when unseen), metadata is caption, section labels are footnote semibold, counts are caption 2 with monospaced digits, and content titles are headline.

### Named Rules

**The Steady Figures Rule.** Counts and ages use tabular figures so a live update does not shift the column.

**The Sentence Case Rule.** Queue and section labels are written in sentence case. Weight and surface mark them as headers.

## Layout

The desktop web app is a two-column grid: a 300px rail that the user can resize (220 to 520px) or collapse, and the main surface. Inbox content is centered with a 1280px maximum and a fluid gutter of `clamp(16px, 3.2cqi, 48px)`. New session forms use an 820px column; the composer and question panel use 860px.

The inbox row is a four-column grid. Title and project stack in the flexible first column, followed by model (120px minimum, 23%), status (174px minimum, 22%) and age (56px, right-aligned). The columns line up down the whole list. The inbox responds to its own width through container queries, so a wide rail and a small window behave the same:

- **Up to 760px:** the model column goes; status is 165px and age is 52px.
- **Up to 560px:** title and age share the first line, project and status the second. Titles may wrap to two lines. Go to becomes an icon.
- **Up to 380px:** only the Needs you filter keeps its count.

At 820px and below, or on a short touch screen, the rail becomes a drawer up to 340px wide and a six-item tab bar appears at the bottom. On a landscape phone the tab bar becomes a 60px left rail. Safe-area insets are respected on every edge.

The shared spacing scale runs 4, 8, 12, 16, 24 and 32px, with small optical values between steps in dense controls. Compact is the default density. Comfortable raises row padding from 6 to 9px, the top bar from 50 to 60px and the thread gap from 16 to 20px. An inbox row adds 5px to the density padding.

On iPhone the app uses system tabs. On iPad it uses a balanced three-column split view: sidebar (ideal 260pt), list (ideal 360pt) and session detail. Lists use 12pt side insets.

### Named Rules

**The Attention First Rule.** Queues run Needs you, Working, Recent. Inside Needs you, questions come first, then failures, reviews and new activity.

**The Identity Survives Rule.** When space runs out, drop the model, then icon labels. Title, project, status and age stay.

**The 44 Rule.** Touch targets are at least 44 by 44, in pixels on the web and points on Apple platforms. A visually smaller control extends its hit area.

## Elevation & Depth

Resting surfaces are flat. Depth comes from tone: Cloud Panel beside White Sheet, with one-pixel lines between regions. Shadows mark things that float above the page, plus a faint one that seats the composer. Shadow color comes from a token per appearance.

**Shadow Vocabulary**

- **Composer** (`0 4px 14px -9px var(--shadow-side)`): the message composer at rest.
- **Menu** (`0 16px 48px -12px var(--shadow)`): menus and popovers.
- **Toast** (`0 10px 30px var(--shadow-toast)`): transient messages.
- **Dialog** (`0 20px 60px var(--shadow)`): modal cards over a dimmed page.
- **Focus halo** (`0 0 0 3px var(--accent-soft)`): search and composer focus, paired with a cobalt border.

### Named Rules

**The Floating Only Rule.** If an element moves with the page, separate it with tone or a line. Lists and queue headers have no shadow.

## Shapes

Corners are gently rounded and grow with the size of the object: 4px for key hints and small marks, 6px for queue headers and counts, 8px for buttons, fields and navigation, 10px for menus and toasts, 14px for the composer and dialogs. Pills are for attention badges, chips and session state pills. Native shapes use the same steps with continuous corners.

Inbox rows are square-edged and full width, divided by a one-pixel rule. Web icons are line drawings on a 24-unit grid with a 1.8 stroke and round joins, in the current text color. Native icons are SF Symbols. A project may carry its own color as a small rounded square beside its name; the inbox on the web uses a folder icon instead.

## Components

### Buttons

Compact and plain, with one filled button for the main action in a view.

- **Shape:** gently rounded (8px), 8px by 13px padding, semibold label (600).
- **Primary:** solid cobalt with on-cobalt text. Hover brightens it by 7%. Disabled turns it neutral, with a Mist Hover fill and Slate Faint text.
- **Secondary:** Mist Hover fill with a Rule Line border; hover moves to Mist Active. Disabled is 55% opacity.
- **Ghost:** transparent with Slate Muted text; hover adds the Mist Hover fill and ink text.
- **Review next:** Cobalt Soft fill and cobalt text with an arrow. It appears only when a session needs the user, and Alt+J does the same.
- **Focus:** a 2px cobalt outline, offset by 2px.

### Inbox Row

The signature component. The entire row is one button that opens its conversation.

- **Content:** title, project with a folder icon, model, status, age. Titles truncate on wide layouts and wrap to two lines on phones.
- **Status:** a 17px line symbol and a word in the same color. Waiting for answer is amber, Error is crimson, Ready for review and New activity are cobalt, working states are teal, and finished or idle states are slate.
- **Same words elsewhere:** the rail uses an 8px dot in the state color with the same word, so Done is a slate dot, and its attention group is also called Needs you. An open session that waits shows the amber question symbol, without motion, beside Waiting for answer. Workspace rows count sessions that need attention.
- **States:** hover fills with Mist Hover and turns the title cobalt. The focus outline is inset by 2px so neighbors do not clip it.
- **Density:** 11px by 12px padding in compact, 14px by 12px in comfortable, 12px by 6px on phones.

### Queue Filters and Headers

- **Filters:** text buttons at least 46px tall on a shared baseline rule. The selected one has cobalt text, a 2px cobalt underline and a Cobalt Soft count. They use `aria-pressed` and disappear when there are no sessions.
- **Headers:** a Cloud Panel band (6px radius) with the queue name and its count. They show only in the All view.
- **More:** each queue shows 30 rows, then a full-width Show more button with the number left.

### Navigation

- **Rail:** Cloud Panel with a right-hand rule. From the top: brand and connection dot, New session, Inbox with its badge, search, then workspaces or sessions. On the inbox it starts as a workspace index, so the same sessions are not listed twice.
- **Current page:** Cobalt Soft fill with cobalt text and `aria-current`.
- **Tab bar:** 20px icons over 11px labels on Cloud Panel. The current tab has ink text and a cobalt icon. The Inbox badge is ringed in the panel color. The bar hides while the keyboard is in use.
- **iPhone and iPad:** system tabs and sidebar, tinted cobalt. The current sidebar row has an 8pt Cobalt Soft fill.

### Inputs

- **Fields:** White Sheet (Night Card in the rail), 8px radius, one-pixel border, 13 to 13.5px text. On touch devices the text is 16px, which stops iOS from zooming. Focus turns the border cobalt; search also gets the focus halo.
- **Paths:** folder paths are set in mono.
- **Composer:** 14px radius on the card surface. The border turns cobalt with a halo while anything inside has focus. Its actions use the line icons.
- **Composer select:** the prompt mode menu matches the controls beside it: 30px tall (44px on touch), 8px radius, a Rule Line border and a line chevron. Hover turns the border cobalt. Forced-colors mode restores the system control.

### Question Panel

A decision sits directly above the composer: Cloud Panel fill, Input Line border, 12px corners, a semibold question and full-width options. Options are white cards (8px radius) with a Rule Line border; hover and selection use a cobalt border and Cobalt Soft fill.

### Chips

Pill outlines (6px by 12px, 13px text) for quick choices such as folders and drives. Hover turns the border cobalt; the selected chip adds Cobalt Soft.

### Menus, Dialogs and Toasts

Raised surface, Input Line border and the matching shadow. Menus have 4px inner padding and 6px item corners. Toasts use a crimson or amber border and text for errors and warnings, and can carry one bold cobalt action. Surfaces enter with a short fade and slight movement (160ms, `cubic-bezier(.2, .8, .2, 1)`).

### Empty and Offline States

An empty queue says what is empty and offers Show all sessions. A new install offers a folder field and Open; a read-only viewer is told that sessions will appear when the host starts them. When the companion is unreachable, an amber line says it is reconnecting.

### Native Session Row

The SwiftUI row starts with the status symbol. Title and age share the first line; status, project color and name, tags and model follow, with the model dropped first when space is short. Below that comes the actual question, error or current task when there is one. At accessibility text sizes the title wraps to three lines and the age moves to its own line. The running symbol pulses unless Reduce Motion is on. Swipe actions and the context menu hold pin, stop, archive, rename and delete.

### Native Queue Control

A segmented control with the same four queues. The selected segment has a Cobalt Soft fill (6pt radius) with cobalt text. It scrolls sideways when large text does not fit and gives selection haptics.

## Do's and Don'ts

### Do:

- **Do** open the conversation directly from its row, with the whole row as the target.
- **Do** show every status as a symbol or dot plus a word, so color is never the only signal.
- **Do** keep project and age visible at every width, down to 320px.
- **Do** use the role tokens so light, night, alternative themes and OLED Black all work.
- **Do** keep 44 by 44 touch targets, including on controls that look smaller.
- **Do** size inbox layouts by container width (760, 560 and 380px), not by the window.
- **Do** use Dynamic Type styles, SF Symbols and system navigation on iPhone and iPad.
- **Do** keep transitions near 160ms and honor Reduce Motion.

### Don't:

- **Don't** turn the inbox into statistic tiles or a grid of cards.
- **Don't** use amber, crimson or teal as decoration.
- **Don't** put a shadow on a list row or queue header.
- **Don't** imply that opening a row approves or completes the work.
- **Don't** let a search or a focused project hide a request from the web inbox.
- **Don't** hide a control from touch users behind hover.
- **Don't** set body or metadata text below Slate Faint contrast (#596b84 on #ffffff, 5.4:1).
