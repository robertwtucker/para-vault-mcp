---
type: project
status: active
created: "{{back:8}}"
updated: "{{back:0}}"
goal: "Decide whether geocoding can move to the new maps provider before the current API is retired in about six months"
area: "Release Planning"
next-action: "Find out whether batch geocoding stays under the new API's rate limit"
tags: [waypoint, spike, dev]
---

# Maps API Migration Spike

Our current maps provider retires its v2 geocoding API in about six months. This spike answers one question before we commit to moving: can the new provider's API do everything we use today, at our volume, without breaking the nightly route build?

## Findings so far
- **Accuracy:** 497 of 500 sample addresses match the current provider. The 3 misses are new-build subdivisions, which the new API resolves to the street.
- **Speed:** single lookups are faster (about 120 ms against 180 ms today).
- **Cost:** in line with what we pay now at our volume.

## Open question

Does nightly batch geocoding stay under the new API's rate limit? The largest fleet sends about 40,000 addresses a night, between 1:00 and 1:45 a.m., before route optimization starts at 2:00. The limit is 600 requests a minute per key.

- If each address counts as a request, the job takes about 67 minutes and misses the window.
- If each batch call (up to 100 addresses) counts as one, it takes under a minute.

The docs don't say which. I asked the provider's support on {{back:0}}. If they don't answer, a timed 5,000-address batch in the sandbox will settle it.

## Tasks
- [x] Get a sandbox key
- [x] Geocode a 500-address sample and compare results
- [x] Read the rate-limit docs
- [ ] Find out whether batch geocoding stays under the new API's rate limit
- [ ] Write a go / no-go recommendation for Priya

## Log
- {{back:0}} — Asked the provider's support how batch calls count against the limit.
- {{back:2}} — Read the rate-limit docs. The batch endpoint is ambiguous; wrote up the open question.
- {{back:3}} — Sample geocode: 497 of 500 match.
