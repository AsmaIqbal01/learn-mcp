# Step 11 notes: Durable Objects

Live server: https://learn-mcp-step-11.asma-mcp.workers.dev/mcp   (not deployed yet)
Route: Semester edition / On my own / FDE Hackathon   (keep one)
Hours: in class ___ · at home ___ · total ___

## What I built and how to run it

<a short explanation, in your words: what the step added to the server, and the commands to run it>

## My decisions

<the choices you made, including anything Claude proposed that you changed, refused or fixed, and why>

- **Two Cloudflare tools upgraded, in this step only (2026-12-27).** This step's `compatibilityDate` is 2026-12-26, the day it was created in UTC. Each tool brings its own copy of the local Workers runtime, and a runtime refuses a date newer than it supports. Step 10 solved this by moving its date back to 2026-12-15; here I kept the date and upgraded the tools instead.
  - `@cloudflare/vitest-plugin` 1.10.3 → 1.13.2, for `npm test`. The old runtime stopped at 2026-12-15, so the tests failed with "The Workers runtime failed to start".
  - `@cloudflare/vite-plugin` 2.0.3 → 2.2.3, for `npm run dev`. The old runtime stopped at 2026-12-22 and refused the date when checked directly.
  - Both now use the same runtime (workerd 2026-12-17), which accepts 2026-12-26. Step 10 and earlier keep their own versions.

## Practice

Practice:   (your answers, given before you saw the key; the practice-questions skill gives you this line)

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
