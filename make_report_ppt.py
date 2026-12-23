"""Generate a detailed PPTX report of the Nifty Strategy Builder changes."""
from pptx import Presentation
from pptx.util import Inches, Pt, Emu
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR

TEAL = RGBColor(0x0F, 0x76, 0x6E)
DARK = RGBColor(0x1E, 0x29, 0x3B)
MUTED = RGBColor(0x64, 0x74, 0x8B)
LIGHT = RGBColor(0xF1, 0xF5, 0xF9)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)
OK = RGBColor(0x16, 0xA3, 0x4A)
WARN = RGBColor(0xD9, 0x77, 0x06)
BG = RGBColor(0xF8, 0xFA, 0xFC)

prs = Presentation()
prs.slide_width = Inches(13.333)
prs.slide_height = Inches(7.5)
BLANK = prs.slide_layouts[6]


def add_slide():
    return prs.slides.add_slide(BLANK)


def rect(slide, x, y, w, h, fill=WHITE, line=None):
    from pptx.enum.shapes import MSO_SHAPE
    sh = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, x, y, w, h)
    sh.fill.solid()
    sh.fill.fore_color.rgb = fill
    if line:
        sh.line.color.rgb = line
        sh.line.width = Pt(1)
    else:
        sh.line.fill.background()
    sh.shadow.inherit = False
    return sh


def txt(slide, x, y, w, h, text, size=14, color=DARK, bold=False, align=PP_ALIGN.LEFT, font="Calibri"):
    tb = slide.shapes.add_textbox(x, y, w, h)
    tf = tb.text_frame
    tf.word_wrap = True
    p = tf.paragraphs[0]
    p.alignment = align
    r = p.add_run()
    r.text = text
    r.font.size = Pt(size)
    r.font.color.rgb = color
    r.font.bold = bold
    r.font.name = font
    return tb


def bullets(slide, x, y, w, h, items, size=13, color=DARK, gap=4):
    tb = slide.shapes.add_textbox(x, y, w, h)
    tf = tb.text_frame
    tf.word_wrap = True
    first = True
    for it in items:
        p = tf.paragraphs[0] if first else tf.add_paragraph()
        first = False
        if isinstance(it, tuple):
            text, is_bold, sub_color = it
        else:
            text, is_bold, sub_color = it, False, color
        r = p.add_run()
        r.text = "• " + text
        r.font.size = Pt(size)
        r.font.color.rgb = sub_color if sub_color else color
        r.font.bold = is_bold
        r.font.name = "Calibri"
        p.space_after = Pt(gap)
    return tb


def table(slide, x, y, w, rows, cols, data, header_fill=TEAL, col_widths=None, font_size=11):
    shape = slide.shapes.add_table(rows, cols, x, y, w, Inches(0.35 * rows))
    tbl = shape.table
    if col_widths:
        total = sum(col_widths)
        for i, cw in enumerate(col_widths):
            tbl.columns[i].width = Emu(int(w * cw / total))
    for r in range(rows):
        for c in range(cols):
            cell = tbl.cell(r, c)
            cell.text = str(data[r][c]) if r < len(data) and c < len(data[r]) else ""
            for p in cell.text_frame.paragraphs:
                for run in p.runs:
                    run.font.size = Pt(font_size)
                    run.font.name = "Calibri"
                    if r == 0:
                        run.font.bold = True
                        run.font.color.rgb = WHITE
                    else:
                        run.font.color.rgb = DARK
            cell.vertical_anchor = MSO_ANCHOR.MIDDLE
            if r == 0:
                cell.fill.solid()
                cell.fill.fore_color.rgb = header_fill
            elif r % 2 == 0:
                cell.fill.solid()
                cell.fill.fore_color.rgb = LIGHT
    return tbl


def header(slide, title, sub=None):
    rect(slide, 0, 0, prs.slide_width, Inches(0.95), fill=TEAL)
    txt(slide, Inches(0.4), Inches(0.12), Inches(12.5), Inches(0.5), title, size=26, color=WHITE, bold=True)
    if sub:
        txt(slide, Inches(0.4), Inches(0.58), Inches(12.5), Inches(0.35), sub, size=13, color=RGBColor(0xCC, 0xE8, 0xE5))


def footer(slide, n):
    txt(slide, Inches(12.4), Inches(7.05), Inches(0.8), Inches(0.3), str(n), size=11, color=MUTED, align=PP_ALIGN.RIGHT)


# ═══════════════════════════ SLIDE 1: TITLE ═══════════════════════════
s = add_slide()
rect(s, 0, 0, prs.slide_width, prs.slide_height, fill=TEAL)
txt(s, Inches(0.8), Inches(1.9), Inches(11.7), Inches(1.0), "NIFTY Strategy Builder", size=48, color=WHITE, bold=True)
txt(s, Inches(0.8), Inches(2.9), Inches(11.7), Inches(0.6), "Detailed Changes Report — Web Application", size=26, color=RGBColor(0xCC, 0xE8, 0xE5))
txt(s, Inches(0.8), Inches(3.7), Inches(11.7), Inches(0.5), "v1.1–v1.4 Paper-Trading Features  +  Free-AI Review Fixes", size=18, color=WHITE)
rect(s, Inches(0.8), Inches(4.5), Inches(5.0), Inches(1.4), fill=RGBColor(0x0B, 0x5D, 0x57))
txt(s, Inches(1.0), Inches(4.65), Inches(4.6), Inches(1.1),
    "Commit: 8ef8bd0  (pushed to origin/main)\nTests: 236 / 236 passing\nDate: 23 December 2026", size=14, color=WHITE)

# ═══════════════════════════ SLIDE 2: EXECUTIVE SUMMARY ═══════════════════════════
s = add_slide()
header(s, "Executive Summary", "What changed and why it matters")
cards = [
    ("4 New Features", "Paper account persistence, performance metrics, .ics export, snapshot diff", OK),
    ("Journal System", "Full paper-trade journal panel with 7 auto-linked event triggers", OK),
    ("4 Bug Fixes", "Free-AI review found: malformed HTML, double-escape, NaN sort, sign loss", WARN),
    ("236/236 Tests", "Full regression suite passes across 3 separate verification runs", OK),
]
for i, (t, d, c) in enumerate(cards):
    x = Inches(0.5 + i * 3.15)
    rect(s, x, Inches(1.3), Inches(2.95), Inches(1.6), fill=LIGHT, line=c)
    txt(s, x + Inches(0.15), Inches(1.45), Inches(2.65), Inches(0.4), t, size=16, color=c, bold=True)
    txt(s, x + Inches(0.15), Inches(1.85), Inches(2.65), Inches(0.95), d, size=11, color=DARK)
bullets(s, Inches(0.6), Inches(3.3), Inches(12.1), Inches(3.4), [
    ("Single-file web app (2.3 MB HTML) — zero build steps, loads directly from Node server", True, DARK),
    ("All features are paper-trading only — no real orders, no brokerage, no live trading", False, MUTED),
    ("Industry-standard graduation rule gates demo-to-live progression (20 trades / 50% WR / PF 1.2 / +EV)", True, DARK),
    ("Hidden-tab guards eliminate background DOM churn when the browser tab is not visible", False, MUTED),
    ("LocalStorage keys: paper-account-v1, paper-trades-v1, chain-snapshot-v1, chain-cache-v1, trade-journal-v1", False, MUTED),
    ("Deployment verified locally with the exact Render startCommand (node Nifty_Option_Chain_Server.js)", False, MUTED),
], size=14)
footer(s, 2)

# ═══════════════════════════ SLIDE 3: PAPER TRADING CORE ═══════════════════════════
s = add_slide()
header(s, "1. Paper Trading — Core Infrastructure", "Foundation features for realistic simulated trading")
table(s, Inches(0.5), Inches(1.3), Inches(12.3), 5, 4, [
    ["Feature", "What It Does", "Key Functions", "Storage Key"],
    ["Account Persistence", "Starting capital, per-contract commission, slippage % — validated on load, saved on click", "loadPaperAccount() / savePaperAccount()", "nifty-paper-account-v1"],
    ["Performance Metrics", "Win rate, expectancy, max drawdown, profit factor, total P&L, graduation rule", "renderPaperPerformanceMetrics()", "— (from trades)"],
    ["Hidden-Tab Guards", "5 intervals skip DOM updates when tab is hidden (trailing SL/TP, market status, NSE tick, Python poll, Yahoo poll)", "document.hidden checks", "—"],
    ["Graduation Rule", "≥20 closed trades, ≥50% win rate, PF ≥ 1.2, positive expectancy → ready for live", "Computed in metrics panel", "—"],
], col_widths=[2.2, 4.6, 3.3, 2.2])
bullets(s, Inches(0.6), Inches(4.4), Inches(12.1), Inches(2.2), [
    ("Metrics are computed from stored closePnl on every closed trade — never from modelled marks", True, DARK),
    ("Max drawdown computed chronologically by closedAt date (localeCompare fix applied)", False, MUTED),
    ("Account panel: 📊 Paper Account — realistic parameters (new section above live dashboard)", False, MUTED),
], size=14)
footer(s, 3)

# ═══════════════════════════ SLIDE 4: .ICS EXPORT ═══════════════════════════
s = add_slide()
header(s, "2. .ics Calendar Export", "Trade window reminders as standard iCalendar events")
rect(s, Inches(0.5), Inches(1.3), Inches(6.0), Inches(2.5), fill=LIGHT, line=TEAL)
txt(s, Inches(0.7), Inches(1.45), Inches(5.6), Inches(0.4), "Three All-Day VEVENTs", size=16, color=TEAL, bold=True)
bullets(s, Inches(0.7), Inches(1.9), Inches(5.6), Inches(1.8), [
    ("Main window: entry date → expiry date (full trade window)", True, DARK),
    ("21-DTE exit gate reminder (exit weekly expiry rolls)", False, DARK),
    ("5-DTE close gate reminder (hold-to-5-DTE target close)", False, DARK),
], size=13)
rect(s, Inches(6.8), Inches(1.3), Inches(6.0), Inches(2.5), fill=LIGHT, line=TEAL)
txt(s, Inches(7.0), Inches(1.45), Inches(5.6), Inches(0.4), "RFC 5545 Compliance", size=16, color=TEAL, bold=True)
bullets(s, Inches(7.0), Inches(1.9), Inches(5.6), Inches(1.8), [
    ("Line folding at 75 octets (icsFoldLine)", False, DARK),
    ("Text escaping for commas/semicolons (icsEsc)", False, DARK),
    ("Filename: {strategy}_window_{YYYYMMDD}.ics", True, DARK),
    ("Button wired via updateExportButtons() + click handler", False, DARK),
], size=13)
rect(s, Inches(0.5), Inches(4.05), Inches(12.3), Inches(2.5), fill=WHITE, line=MUTED)
txt(s, Inches(0.7), Inches(4.2), Inches(11.9), Inches(0.4), "Button Location", size=14, color=DARK, bold=True)
txt(s, Inches(0.7), Inches(4.6), Inches(11.9), Inches(0.4),
    "Positions panel → Export buttons row: [Export CSV] [Export JSON] [Export .ics] [📸 Save Snapshot] [🔍 Diff]", size=13, color=DARK)
txt(s, Inches(0.7), Inches(5.05), Inches(11.9), Inches(0.4),
    "Disabled until legs with entry prices are loaded (same gating as CSV/JSON exports)", size=13, color=MUTED)
txt(s, Inches(0.7), Inches(5.5), Inches(11.9), Inches(0.4),
    "Users import the .ics into Google Calendar / Outlook / Apple Calendar to get expiry reminders", size=13, color=MUTED)
footer(s, 4)

# ═══════════════════════════ SLIDE 5: SNAPSHOT DIFF ═══════════════════════════
s = add_slide()
header(s, "3. Snapshot Diff — Chain Comparison Tool", "Compare the live option chain against a saved snapshot")
table(s, Inches(0.5), Inches(1.3), Inches(12.3), 5, 3, [
    ["Component", "ID / Button", "Behavior"],
    ["Save Snapshot", "#saveChainSnapshotBtn (📸)", "Stores current state.chain under nifty-chain-snapshot-v1; enables the Diff button"],
    ["Diff", "#diffChainSnapshotBtn (🔍)", "Compares live chain vs saved snapshot; renders per-strike changes into the panel"],
    ["Diff Panel", "#chainSnapshotDiff", "Added/removed strikes + CE/PE LTP, OI, IV changes per strike, with deltas"],
    ["Data Extractor", "compactChain()", "Map keyed by strike → {ce/pe: ltp, iv, oi} for fast comparison"],
], col_widths=[2.5, 3.4, 6.4])
bullets(s, Inches(0.6), Inches(4.3), Inches(12.1), Inches(2.3), [
    ("Bug fixed during review: added/removed strike sets were swapped — now cur−prev = added, prev−cur = removed", True, DARK),
    ("Panel visibility fixed: display:block on diff (was permanently display:none)", True, DARK),
    ("Graceful empty states: \"No live chain data\" / \"No saved snapshot yet — click Save Snapshot first\"", False, MUTED),
    ("Delta column shows signed change (+ added to LTP/OI) since the snapshot was taken", False, MUTED),
], size=14)
footer(s, 5)

# ═══════════════════════════ SLIDE 6: JOURNAL PANEL ═══════════════════════════
s = add_slide()
header(s, "4. Paper Trade Journal Panel", "New UI: every paper-trade event in one chronological list")
rect(s, Inches(0.5), Inches(1.3), Inches(5.9), Inches(2.9), fill=LIGHT, line=TEAL)
txt(s, Inches(0.7), Inches(1.45), Inches(5.5), Inches(0.4), "Panel Layout", size=16, color=TEAL, bold=True)
bullets(s, Inches(0.7), Inches(1.9), Inches(5.5), Inches(2.2), [
    ("#paperJournalPanel — styled like metrics panel (panel-alt background)", False, DARK),
    ("Header: 📋 Paper trade journal — every paper-trade event", False, DARK),
    ("Manual input: #paperEventNew text field + \"+ Add\" button", True, DARK),
    ("Event list: #paperEvents (flex column, newest first)", False, DARK),
    ("Placed after Saved paper trades list, before payoff graph", False, DARK),
], size=12)
rect(s, Inches(6.7), Inches(1.3), Inches(6.1), Inches(2.9), fill=LIGHT, line=TEAL)
txt(s, Inches(6.9), Inches(1.45), Inches(5.7), Inches(0.4), "Manual Journal Entry", size=16, color=TEAL, bold=True)
bullets(s, Inches(6.9), Inches(1.9), Inches(5.7), Inches(2.2), [
    ("User types a note (e.g. \"Stopped out early — respected 2× credit rule\")", False, DARK),
    ("Clicks \"+ Add\" → event stored on the monitored trade: { at: Date.now(), text: \"Manual journal: …\" }", True, DARK),
    ("Toast confirms: \"Journal event added.\"", False, DARK),
    ("If no open trade: \"No open paper trade to attach a journal event to.\"", False, DARK),
    ("No double-escape: raw text stored; pfEsc() applied once at render", True, OK),
], size=12)
txt(s, Inches(0.6), Inches(4.4), Inches(12.1), Inches(0.4),
    "Journal renders ALL events from ALL paper trades (flatMap of trade.events), newest first, with timestamps.", size=14, color=DARK, bold=True)
footer(s, 6)

# ═══════════════════════════ SLIDE 7: AUTO-LINKING EVENTS ═══════════════════════════
s = add_slide()
header(s, "5. Journal Auto-Linking — 7 Event Triggers", "Zero-click logging: events appear automatically")
table(s, Inches(0.5), Inches(1.3), Inches(12.3), 8, 3, [
    ["Trigger", "Event Text (auto-prefixed)", "Function"],
    ["Trade closed", "\u201cClosed paper trade.\u201d", "closePaperTrade()"],
    ["Roll ±50 pts", "\u201cRolled strikes ±50 pts: closed and reopened at current prices; banked ₹X\u201d", "rollPaperTrade()"],
    ["Target profit booked", "\u201c🎉 Target profit booked!\u201d", "bannerBookProfitBtn handler"],
    ["Auto-adjustment booked", "\u201c🤖 {label}: {legs} — banked ₹X (live/last-close/~model). {reason}\u201d", "autoAdj63Execute()"],
    ["Manual adjustment (adjust84)", "\u201cManual adjustment booked: {title} — banked ₹X after est. costs. Paper only.\u201d", "adjust84 book path"],
    ["Loaded from deck", "\u201cLoaded paper trade legs into the builder.\u201d  (NEW — added this release)", "paperTradesListBody 'load'"],
    ["New trade saved", "\u201cSaved paper trade: {name} (hold to 5 DTE)\u201d", "savePaperTradeBtn handler"],
], col_widths=[3.0, 6.3, 3.0], font_size=10)
txt(s, Inches(0.6), Inches(5.6), Inches(12.1), Inches(0.6),
    "Every event carries a timestamp and persists with the trade in localStorage — the journal survives page reloads.", size=14, color=DARK, bold=True)
footer(s, 7)

# ═══════════════════════════ SLIDE 8: BUG FIXES ═══════════════════════════
s = add_slide()
header(s, "6. Free-AI Review — 4 Bugs Found & Fixed", "Code review findings and their fixes")
table(s, Inches(0.5), Inches(1.3), Inches(12.3), 5, 4, [
    ["Bug", "Location", "Impact", "Fix"],
    ["Malformed HTML\n<div <div class=\"k\"", "Line 23757 — Free-AI suggestions MAX PROFIT card", "Broken card rendering in rule-based suggestions", "Removed duplicate <div tag"],
    ["Double-escape journal text", "Line 16756 — Manual journal entry", "& renders as &amp; (double HTML-escaped)", "Store raw text; escape once at render via pfEsc()"],
    ["Chronology sort returns NaN", "Line 12767 — Metrics max drawdown", "ISO date strings subtracted → NaN → wrong drawdown order", "localeCompare() for YYYY-MM-DD strings"],
    ["Sign loss in metrics fmt()", "Line 12773 — Expectancy / maxDD / total P&L", "Negative totals displayed as positive ₹ values", "Removed Math.abs(); sign preserved in toFixed(2)"],
], col_widths=[2.7, 3.0, 3.3, 3.3], font_size=10)
bullets(s, Inches(0.6), Inches(4.6), Inches(12.1), Inches(1.8), [
    ("All 4 fixes verified with 3 separate full-suite runs — 236/236 passing after every change", True, OK),
    ("The chronology fix makes max drawdown accurate for the first time (was list-order, not date-order)", True, DARK),
    ("The sign fix means negative expectancy now displays correctly as a red ₹-X value", False, MUTED),
], size=14)
footer(s, 8)

# ═══════════════════════════ SLIDE 9: LOADING/EMPTY STATES ═══════════════════════════
s = add_slide()
header(s, "7. Skeleton / Loading / Empty State Coverage", "Verified across all data-fetching sections")
table(s, Inches(0.5), Inches(1.3), Inches(12.3), 9, 3, [
    ["Selector", "Class", "Purpose"],
    ["#bestNowBody", ".loading-state", "Best-strategy-now regime loading spinner"],
    ["#tradeDates51Body", ".loading-state", "Expiry dates loading"],
    ["#pfSummary / #riskDashBody", ".loading-state", "Portfolio summary / risk dashboard"],
    ["#autoAdj63LedgerBody", ".empty-state", "No auto adjustment trades booked yet"],
    ["#findBestBody", ".empty-state", "No Find-Best ranking yet"],
    ["#allTradesBody71", ".empty-state", "No all-trades run yet"],
    ["#adj61LedgerBody", ".empty-state", "No adjustment trades in simulation"],
    ["Any tbody (fallback)", ".ux32-empty .empty-state", "Generic empty via emptyStates() on load"],
], col_widths=[3.6, 3.2, 5.5], font_size=11)
txt(s, Inches(0.6), Inches(5.4), Inches(12.1), Inches(0.5),
    "CSS infrastructure: .skeleton-loader, .skeleton-bar, .loading-state .spinner, .empty-state .empty-icon, .table-wrap", size=13, color=MUTED)
footer(s, 9)

# ═══════════════════════════ SLIDE 10: TEST RESULTS ═══════════════════════════
s = add_slide()
header(s, "8. Test Results — 236 / 236 Passing", "node --test builder-dom.test.js")
rect(s, Inches(0.5), Inches(1.3), Inches(12.3), Inches(1.5), fill=RGBColor(0xEC, 0xFD, 0xF5), line=OK)
txt(s, Inches(0.8), Inches(1.5), Inches(11.7), Inches(0.5), "✔  236 pass   ✘  0 fail   ○  0 skipped", size=28, color=OK, bold=True)
txt(s, Inches(0.8), Inches(2.15), Inches(11.7), Inches(0.4), "Verified across 3 separate full-suite runs (after each fix + final)", size=14, color=MUTED)
table(s, Inches(0.5), Inches(3.1), Inches(6.1), 6, 2, [
    ["Category", "Examples"],
    ["Paper trading", "save/reload round-trip, storage failure toast, close P&L accounting"],
    ["Layout/adjust", "adjust1–85: tabs, panels, mobile, sticky, focus, beginner mode"],
    ["Backtest", "day-by-day, monthly, Monte Carlo, POP agreement, r=6.5% pricing"],
    ["Data integrity", "NSE fetch, corrupt cache, stale-quote guards, import/export"],
    ["Charts/Canvas", "payoff draw, OI chart, history chart, zero-width retry"],
], col_widths=[2.3, 3.8], font_size=10)
rect(s, Inches(6.9), Inches(3.1), Inches(5.9), Inches(3.0), fill=LIGHT, line=MUTED)
txt(s, Inches(7.1), Inches(3.25), Inches(5.5), Inches(0.4), "Full npm test Suite", size=15, color=DARK, bold=True)
bullets(s, Inches(7.1), Inches(3.7), Inches(5.5), Inches(2.3), [
    ("builder-dom.test.js — 236 DOM tests", False, DARK),
    ("payoff-math.test.js — payoff engine", False, DARK),
    ("backtest-core.test.js — backtest engine", False, DARK),
    ("Nifty_Option_Chain_Server.test.js — HTTP routes", False, DARK),
    ("+ verification, simulator, pages, v2-fix, master tests", False, DARK),
], size=12)
footer(s, 10)

# ═══════════════════════════ SLIDE 11: DEPLOYMENT ═══════════════════════════
s = add_slide()
header(s, "9. Deployment Status", "Local verified; Render sleeping on free tier")
table(s, Inches(0.5), Inches(1.3), Inches(12.3), 5, 3, [
    ["Environment", "Status", "Details"],
    ["Local (node Nifty_Option_Chain_Server.js)", "WORKING", "/health returns {status:ok}; full HTML served with all tabs"],
    ["Render (nifty-strategy-builder.onrender.com)", "SLEEPING (free tier)", "503 when idle — cold-start ~30s on first visit; expected on free plan"],
    ["Git (origin/main)", "UP TO DATE", "Commit 8ef8bd0 pushed; working tree clean"],
    ["render.yaml config", "CORRECT", "startCommand: node Nifty_Option_Chain_Server.js; healthCheckPath: /health"],
], col_widths=[4.0, 2.2, 6.1], font_size=11)
bullets(s, Inches(0.6), Inches(4.5), Inches(12.1), Inches(2.0), [
    ("Verified locally with the exact Render startCommand — same server code, same routes", True, DARK),
    ("Render free tier sleeps after inactivity; visiting the URL wakes it within ~30 seconds", False, MUTED),
    ("Live NSE data availability depends on NSE access; limited outside Indian market hours", False, MUTED),
], size=14)
footer(s, 11)

# ═══════════════════════════ SLIDE 12: USER-FACING IMPACT ═══════════════════════════
s = add_slide()
header(s, "10. What the User Sees", "New buttons, panels, and behaviors in the web UI")
rect(s, Inches(0.5), Inches(1.3), Inches(6.0), Inches(2.6), fill=LIGHT, line=TEAL)
txt(s, Inches(0.7), Inches(1.45), Inches(5.6), Inches(0.4), "New Buttons (Positions panel)", size=15, color=TEAL, bold=True)
bullets(s, Inches(0.7), Inches(1.9), Inches(5.6), Inches(1.9), [
    ("Export .ics — calendar file with 3 trade-window reminders", False, DARK),
    ("📸 Save Snapshot — capture the current option chain", False, DARK),
    ("🔍 Diff — per-strike CE/PE changes since snapshot", False, DARK),
], size=12)
rect(s, Inches(6.8), Inches(1.3), Inches(6.0), Inches(2.6), fill=LIGHT, line=TEAL)
txt(s, Inches(7.0), Inches(1.45), Inches(5.6), Inches(0.4), "Paper Trade Deck (bottom)", size=15, color=TEAL, bold=True)
bullets(s, Inches(7.0), Inches(1.9), Inches(5.6), Inches(1.9), [
    ("📊 Paper Account panel — capital / commission / slippage inputs", False, DARK),
    ("📋 Paper trade journal — manual notes + 7 auto event types", False, DARK),
    ("Performance metrics tiles — win rate, expectancy, drawdown, PF", False, DARK),
], size=12)
rect(s, Inches(0.5), Inches(4.1), Inches(12.3), Inches(2.4), fill=WHITE, line=MUTED)
txt(s, Inches(0.7), Inches(4.25), Inches(11.9), Inches(0.4), "Behavioral Improvements", size=14, color=DARK, bold=True)
bullets(s, Inches(0.7), Inches(4.65), Inches(11.9), Inches(1.7), [
    ("Background tabs no longer burn CPU (5 guarded intervals) — battery-friendly", False, DARK),
    ("Loading spinners and empty states across every data section — no silent blanks", False, DARK),
    ("Graduation rule tells the user when paper results justify live deployment", False, DARK),
    ("All paper features labelled \"paper only — no real order\" for safety", False, MUTED),
], size=12)
footer(s, 12)

# ═══════════════════════════ SLIDE 13: CHECKLIST ═══════════════════════════
s = add_slide()
header(s, "11. Verification Checklist", "Every item confirmed before push")
items = [
    "236/236 tests pass (3 runs)",
    "Local server starts; /health = 200",
    "Full HTML renders with all tabs",
    "Paper account save/load persists",
    "Journal auto-links on all 7 triggers",
    "Snapshot diff: correct added/removed/changed",
    ".ics downloads with 3 VEVENTs (RFC 5545)",
    "Hidden-tab guards prevent background churn",
    "No double-escape in journal rendering",
    "Metrics sort chronologically; signs preserved",
    "Free-AI suggestions render without malformed HTML",
    "Commit 8ef8bd0 pushed; working tree clean",
]
for i, item in enumerate(items):
    col = i // 6
    row = i % 6
    x = Inches(0.6 + col * 6.3)
    y = Inches(1.5 + row * 0.75)
    txt(s, x, y, Inches(0.4), Inches(0.4), "✔", size=18, color=OK, bold=True)
    txt(s, x + Inches(0.45), y + Inches(0.05), Inches(5.6), Inches(0.4), item, size=14, color=DARK)
footer(s, 13)

# ═══════════════════════════ SLIDE 14: CLOSE ═══════════════════════════
s = add_slide()
rect(s, 0, 0, prs.slide_width, prs.slide_height, fill=TEAL)
txt(s, Inches(0.8), Inches(2.4), Inches(11.7), Inches(0.8), "All changes pushed and verified.", size=36, color=WHITE, bold=True)
txt(s, Inches(0.8), Inches(3.4), Inches(11.7), Inches(0.5), "Nifty Strategy Builder — v1.1–v1.4 paper-trading features + free-AI review fixes", size=18, color=RGBColor(0xCC, 0xE8, 0xE5))
txt(s, Inches(0.8), Inches(4.1), Inches(11.7), Inches(0.5), "Commit 8ef8bd0 · 236/236 tests passing · https://nifty-strategy-builder.onrender.com/", size=15, color=RGBColor(0xCC, 0xE8, 0xE5))

prs.save(r"C:\Code_Project\Nifty_Strategy_Builder_Changes_Report.pptx")
print("PPTX saved:", prs.slide_width, "x", prs.slide_height)
print("Slides:", len(prs.slides._sldIdLst))
