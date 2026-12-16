---
name: Spanrail Cloud
description: Existing Obsidian Telemetry workspace, preserved during remediation
colors:
  canvas: "#050b0f"
  surface: "#0c161c"
  subtle: "#14232b"
  raised: "#1b2d37"
  ink: "#f0f5f7"
  secondary: "#93a6b1"
  muted: "#788d99"
  brand: "#2ea8d1"
  brand-text: "#4cc0e6"
  pending: "#f2994a"
  pass: "#34d399"
  fail: "#f87171"
  edited: "#c084fc"
typography:
  body:
    fontFamily: "Plus Jakarta Sans Variable"
  telemetry:
    fontFamily: "JetBrains Mono Variable"
rounded:
  control: "6px"
  panel: "8px"
  recovery: "12px"
---

# Design System: Spanrail Cloud

## Overview

The incumbent Obsidian Telemetry system is a precise operational workspace. The remediation preserves solid dark surfaces, restrained cyan, semantic status color and dense inspection tools. The refund story sits inside the workspace, using the same controls and data rather than a replacement marketing screen.

## Colors

CSS primitives in apps/web/src/app/globals.css feed semantic background, ink, status and component tokens. Cyan identifies primary actions and focus; amber identifies paused work; green, red and violet distinguish success, failure and edits. Pair status color with text. Contrast must be measured on the actual surface.

## Typography

Use the existing self-hosted Jakarta family for prose and controls, JetBrains Mono for identifiers, JSON and telemetry. Existing workbench titles use approximately 20–24px, body/controls 13–14px and supporting labels 11–12px. Touch form inputs are at least 16px. Keep sentence case and avoid repetitive eyebrows.

## Layout

Retain the 48px top bar, 228px desktop sidebar, 460px inspector and 56px phone dock. Phone is below 768px, tablet 768–1023px, desktop begins at 1024px. The ledger must preserve reachable data when available width cannot fit all columns. Use the established inspector dialog where a persistent side pane compresses the ledger.

## Elevation & Depth

Opaque tonal layering and thin neutral borders establish depth. No new glass, blur, glow or decorative gradients. Error/loading/empty states occupy stable space.

## Shapes

Controls use small radii, panels modest rounded corners, and status chips compact pills. Preserve the payload before/after diff as the signature inspection surface.

The full-page recovery screen uses a 12px radius. The Open Graph logo's 10px frame and 2px mark details are image geometry, outside the workspace control scale.

## Components

Keep native links and buttons with visible focus. Make pending, disabled, error and recovery behavior explicit. Queue selections link to the exact trace. Simulation provenance is persistent at review, outcome and evaluation. Phone hit areas reach 44px; desktop can keep density.

## Do's and Don'ts

- Do retain existing tokens, fonts, semantic statuses and solid surfaces.
- Do use motion only to explain selection/state and honor reduced-motion preferences.
- Do preserve context through refund → review/edit → outcome → trace → regression case.
- Don't fabricate execution, settlement, measured usage, performance or provider success.
- Don't replace the workspace identity or add decorative screens during correctness repairs.
