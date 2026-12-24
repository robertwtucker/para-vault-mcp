---
type: meeting
created: "{{back:1}}"
attendees: [Priya, Marcus]
tags: [meeting, offline-mode]
---

# Offline Mode Spec Review Prep

**Date:** {{back:1}} · **With:** Priya (engineering lead), Marcus (design) · **Project:** [[1-Projects/Offline Mode Spec/_project|Offline Mode Spec]]

## Purpose
Agree on what Dana needs to review before we ask Support to sign off.

## Notes
- Drivers keep their route, stop list and delivery confirmations offline for up to 8 hours. Photos queue on the device.
- On reconnect, the driver's device wins on delivery status and dispatch wins on route changes. Priya flagged the case where both change the same stop.
- Marcus walked through the offline banner and the "queued" badge on stops.

## Decisions for Dana
1. What Support tells a dispatcher when a driver has been offline for over an hour.
2. Whether queued deliveries count as complete on the customer's tracking link.
3. The wording of the offline banner drivers see.

## Action items
- [x] Send Dana draft v2 with the three decisions — me
- [ ] Write up the rule for when the driver and dispatch both change the same stop — Priya
