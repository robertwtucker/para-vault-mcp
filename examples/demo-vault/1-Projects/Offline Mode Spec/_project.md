---
type: project
status: active
created: "{{back:12}}"
updated: "{{back:1}}"
goal: "Drivers keep working their route when the signal drops"
area: "Release Planning"
next-action: "Nudge Dana for her review of the offline mode spec"
tags: [waypoint, spec, pm]
---

# Offline Mode Spec

Drivers lose signal in parking garages, rural stretches and loading docks. Today the app freezes the route and stops recording deliveries until it reconnects, and drivers fall back to paper. This spec covers what keeps working offline, how the app syncs when the signal comes back, and what dispatchers see in the meantime.

## Where it stands

Draft v2 is with Dana (Support lead) for sign-off. She owns how Support explains offline drivers to dispatchers, so three decisions are hers:

1. What Support tells a dispatcher when a driver has been offline for over an hour.
2. Whether queued deliveries count as complete on the customer's tracking link.
3. The wording of the offline banner drivers see.

## Tasks
- [x] Write draft v1
- [x] Fold in engineering comments (draft v2)
- [x] Review prep with Priya and Marcus
- [ ] Spec review sign-off → waiting on Dana (Support lead)
- [ ] Nudge Dana for her review of the offline mode spec
- [ ] Hand the signed-off spec to engineering for February sizing

## Log
- {{back:1}} — Sent Dana draft v2 and the three decisions. She's out until after the new year.
- {{back:2}} — Shared draft v2 with Priya and Marcus ahead of review prep.
- {{back:4}} — Folded engineering comments into draft v2.
