# Step 10 notes: Skills over MCP

Live server: https://learn-mcp-step-10.asma-mcp.workers.dev/mcp   (not deployed yet)
Route: Semester edition / On my own / FDE Hackathon   (keep one)
Hours: in class ___ · at home ___ · total ___
Defence video: <link>   (defence 3, required: step 10 ends milestone 3)

## What I built and how to run it

<a short explanation, in your words: what the step added to the server, and the commands to run it>

## My decisions

<the choices you made, including anything Claude proposed that you changed, refused or fixed, and why>

- **Compatibility date moved back to 2026-12-15 (2026-12-21).** `npm test` failed with "The Workers runtime failed to start": `cloudflare.config.ts` set `compatibilityDate` to 2026-12-18, but the local workerd from `@cloudflare/vitest-plugin` 1.10.3 supports dates only up to 2026-12-15. I changed only that date. It is safe because the date only decides which dated runtime changes the Worker gets, and this step uses none from 16 to 18 December. I will move the date forward once `@cloudflare/vitest-plugin` is upgraded to a release whose runtime supports it.

## Client support for Skills over MCP

<the support status in Claude and ChatGPT from https://modelcontextprotocol.io/extensions/client-matrix, with the date you checked, and what you saw in each client>

## Testing

<the prompts you used, signed in as users from two companies, and the screenshot that shows each result (claude.png, chatgpt.png)>

## Practice

Practice:   (your answers, given before you saw the key; the practice-questions skill gives you this line)

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
