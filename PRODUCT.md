# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

## Users

Developers running multiple coding-agent sessions across projects on one or more hosts. They monitor work at a desk or check for a decision from an iPhone or iPad.

## Product Purpose

OMP Control Room lets a developer follow sessions, answer pending questions and review changes without switching between terminals. Monitoring many sessions and spotting requests for review is the priority on both the browser/desktop client and the native iOS app.

## Operating Context

The web client runs in a browser, as an installed web app, and inside the desktop shell. The SwiftUI client uses phone tabs and a regular-width split view. Both show companion sessions and terminal history. A user may be on a slow link or connected read-only.

## Capabilities and Constraints

Preserve session and project organization, navigation, search, creation, pinned work, archive, multiple engines, session detail, live updates, and device access boundaries. Distinguish waiting for an answer, ready for review, failed, unread, and working. Never infer approval or completion from opening a row.

## Product Principles

- Surface decisions before routine updates.
- Keep project and session identity visible while scanning.
- Make the path from a status to its conversation direct.
- Preserve platform conventions, saved preferences, and keyboard and touch access.

## Evidence on Hand

The project README, docs/features.md and docs/ios.md describe workflows. The browser fixtures use isolated companion data. The web and native clients are in local-dist and ios/OMPCompanionKit respectively.
