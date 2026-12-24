---
type: resource
created: "{{back:3}}"
updated: "{{back:2}}"
tags: [waypoint, maps, reference]
---

# Geocoding API Notes

Reference notes on the new maps provider's geocoding API, from the [[1-Projects/Maps API Migration Spike/_project|Maps API Migration Spike]].

## Limits
- 600 requests a minute per key. Going over returns HTTP 429 with a `Retry-After` header.
- The batch endpoint takes up to 100 addresses per call. The docs don't say whether a batch counts as one request or as one per address.

## Keys
- One key per environment. The sandbox has the same limits as production.

## Differences from the current provider
- Returns a confidence score from 0 to 1 instead of a match type.
- New-build addresses can be missing for a few months; lookups fall back to the street.
