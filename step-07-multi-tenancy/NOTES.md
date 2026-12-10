Live MCP URL: https://learn-mcp-step-07.asma-mcp.workers.dev/mcp

# Step 7: Multi-tenancy

## The two companies on the deployed server

| Company | Tier | Database (Hyperdrive binding) |
|---|---|---|
| zuhan's company (`2nOwWbtLhljUL0f5zMCSbqbizH8wSAXt`) | shared | `HYPERDRIVE` |
| nauman's company (`sE0P6XRvzvEaI0D676kdldvAZbJPGLTR`) | dedicated | `HYPERDRIVE_ENTERPRISE` |

Read-only check of both Neon databases (2026-12-09). Each query ran in a `read only` transaction with the company set, and was rolled back:

| Database | Company | All orders | SO-0125 / SO-0126 |
|---|---|---|---|
| `HYPERDRIVE` (shared) | zuhan | 124 | 0 |
| `HYPERDRIVE` (shared) | nauman | 0 | 0 |
| `HYPERDRIVE_ENTERPRISE` | zuhan | 0 | 0 |
| `HYPERDRIVE_ENTERPRISE` | nauman | 126 | 2 |

Nauman's orders, including the two new ones, are only in the dedicated database. Zuhan's are only in the shared one.

## Live tests (Claude and ChatGPT)

- Two companies: zuhan's on the shared tier, nauman's on the dedicated tier.
- Nauman's SO-0125 and SO-0126 were not visible to zuhan.
- An admin changed the company settings.
- `invite_member` made an invitation link, and it was accepted.
- The company picker showed both companies on reconnect.
- Nauman, as a member of zuhan's company, was refused `update_company_settings`.

## Screenshots

| File | What it shows |
|---|---|
| `claude.png` | Claude: "Show me our 3 most recent orders": SO-0120, SO-0119, SO-0118, the company's own seeded orders. |
| `claude-settings.png` | Claude: an admin sets the currency back to USD and the threshold to 5000 (`update_company_settings`). |
| `claude-picker.png` | Claude: `list_my_companies`: zuhan's company, admin, the company this connection uses, and how to switch by reconnecting. |
| `chatgpt.png` | ChatGPT: "Show me our 5 most recent orders": SO-0120 to SO-0116. |
| `chatgpt-order.png` | ChatGPT: `create_order` for Bluebell Pharmacy, 7 × Dish Soap 1L, creates SO-0125 (24.64). |
| `chatgpt-recent-orders.png` | ChatGPT: the 3 most recent orders, with SO-0125 at the top. |
| `chatgpt-order2-created.png` | ChatGPT: the same request sent again creates SO-0126, a second identical order (see below). |
| `chatgpt-show-recent.png` | ChatGPT: the 3 most recent orders, SO-0126 and SO-0125, which the model flags as two separate orders. |
| `chatgpt-order-created.png` | ChatGPT: "Show me the order Nauman just created for 7 Dish Soap 1L": not found. The only Dish Soap 1L records it finds are the caller's own (5 units). This is the cross-company request being refused. |
| `chatgpt-picker.png` | ChatGPT: `list_my_companies` as nauman: Nauman's Company, admin, current. |
| `chatgpt-member-refused.png` | ChatGPT: "Set our currency to EUR" as a member: refused, "only a company admin can change company settings", nothing changed. |
| `chatgpt-picker-two.png` | The company picker after reconnecting as nauman: "Which company is this connection for?" with both companies, nauman's (admin) and zuhan's (member). |
| `claude-cross-company-refused.png` | Claude, in zuhan's company: "Show me the Bluebell Pharmacy order with 7 Dish Soap 1L": not found. It shows only zuhan's own SO-0030 (5 units), never nauman's 7-unit SO-0125/SO-0126. This is the cross-company request refused in Claude. |
| `claude-signin.png` | The server's sign-in page while connecting Claude as nauman. The email field shows the test account `nauman.second@example.com` (a reserved test domain); the password is masked. |
| `claude-picker2.png` | The company picker while connecting Claude as nauman: both companies, nauman's (admin) and zuhan's (member). |
| `claude-nauman-orders.png` | Claude, nauman's company: the 3 most recent orders, SO-0126 and SO-0125 at the top (they exist only in nauman's company). Claude also points out the two look like the same order entered twice. |
| `chatgpt-zuhan-orders.png` | ChatGPT, zuhan's company: the 3 most recent orders, SO-0120 to SO-0118, with no SO-0125 or SO-0126. Zuhan's company sees only its own orders. |
| `chatgpt-cross-company-refused.png` | ChatGPT, zuhan's company: "Show me the Bluebell Pharmacy order with 7 Dish Soap 1L": only zuhan's own SO-0030 (5 units), and it couldn't find an order with 7 Dish Soap 1L. This is the cross-company request refused in ChatGPT, after nauman's orders existed. |

## Known issue

- `create_order` isn't idempotent: sending the same request again makes a second order. SO-0125 and SO-0126 in nauman's company are duplicates from a retry (the same 7 × Dish Soap 1L for Bluebell Pharmacy, sent twice). Both are kept.

## Reflection
- **Learned:** Small companies share one database, kept apart by row-level security, while a big company gets its own enterprise database. Every request checks the tenant registry and membership, so an unknown company or a removed member is refused on the very next call, and only admins can change settings or manage members.
- **Hard:** Low memory made the tests time out, so I ran them in small groups. The browser also remembered an old sign-in, so Claude and ChatGPT were secretly the same user until I used incognito.
- **Next time:** I will always match the AI's "all passed" against my own evidence, like screenshots and test output, because today they did not match and only checking caught it.
