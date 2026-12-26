import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { beforeAll, describe, expect, it } from "vitest";
import { WIDGETS } from "../src/widgets/catalog.js";
import { signUpTestUser } from "./auth.js";
import { rpc, useToken } from "./mcp.js";

// The widgets (step 9), served as ui:// resources through /mcp, as Claude or ChatGPT
// would fetch them. Cross-tenant checks are in test/tenancy/resources-prompts.test.ts.

interface ListedResource {
  uri: string;
  name: string;
  mimeType?: string;
}
interface ResourceContent {
  uri: string;
  mimeType: string;
  text: string;
}

beforeAll(async () => {
  useToken((await signUpTestUser("Widget Wanda")).token);
});

async function read(uri: string): Promise<ResourceContent> {
  const body = await rpc("resources/read", { uri });
  const contents = (body.result as { contents: ResourceContent[] }).contents;
  expect(contents).toHaveLength(1);
  return contents[0]!;
}

describe("tools linked to widgets", () => {
  // Which widget each tool opens. A tool not listed here must have no widget.
  const LINKS: Record<string, string> = {
    list_orders: WIDGETS.ordersTable.uri,
    get_sales_summary: WIDGETS.salesChart.uri,
    start_order: WIDGETS.orderForm.uri,
  };

  it("points each linked tool at its widget, in the standard key and the older one", async () => {
    const body = await rpc("tools/list");
    const tools = (body.result as { tools: { name: string; _meta?: Record<string, unknown> }[] }).tools;
    for (const tool of tools) {
      const meta = tool._meta ?? {};
      const linked = (meta.ui as { resourceUri?: string } | undefined)?.resourceUri;
      expect(linked, tool.name).toBe(LINKS[tool.name]);
      // registerAppTool also fills the older key, for hosts that still read it.
      expect(meta["ui/resourceUri"], tool.name).toBe(LINKS[tool.name]);
    }
  });

  it("says in each linked tool's description what the user will see, so the model picks the right one", async () => {
    // The model only reads the description when choosing a tool; if it doesn't say "table",
    // "chart" or "form", nothing steers "chart our sales" to the chart.
    const SHOWS: Record<string, string> = { list_orders: "table", get_sales_summary: "chart", start_order: "form" };
    const tools = ((await rpc("tools/list")).result as { tools: { name: string; description?: string }[] }).tools;
    for (const [name, word] of Object.entries(SHOWS)) {
      expect(tools.find((tool) => tool.name === name)?.description, name).toContain(word);
    }
    // And the tools that overlap point the model to the widget instead.
    const description = (name: string) => tools.find((tool) => tool.name === name)?.description ?? "";
    expect(description("answer_business_question")).toContain("get_sales_summary");
    expect(description("create_order")).toContain("start_order");
    // The form is for an order placed in one go, the draft for one built over several messages.
    expect(description("start_order")).toContain("add_to_draft");
    expect(description("add_to_draft")).toContain("start_order");
  });

  it("links only to widgets the server actually serves", () => {
    const served = new Set<string>(Object.values(WIDGETS).map((widget) => widget.uri));
    for (const uri of Object.values(LINKS)) expect(served.has(uri), uri).toBe(true);
  });
});

describe("widget resources", () => {
  it("lists every widget as a ui:// resource with the MCP Apps MIME type", async () => {
    const body = await rpc("resources/list");
    const listed = (body.result as { resources: ListedResource[] }).resources;
    for (const widget of Object.values(WIDGETS)) {
      const found = listed.find((resource) => resource.uri === widget.uri);
      expect(found, widget.uri).toBeDefined();
      expect(found!.uri.startsWith("ui://")).toBe(true);
      expect(found!.mimeType).toBe(RESOURCE_MIME_TYPE);
    }
  });

  for (const widget of Object.values(WIDGETS)) {
    describe(widget.uri, () => {
      it("reads back as one HTML document with the MCP Apps MIME type", async () => {
        const content = await read(widget.uri);
        expect(content.uri).toBe(widget.uri);
        // text/html;profile=mcp-app: this is what makes the host show a frame, not text.
        expect(content.mimeType).toBe("text/html;profile=mcp-app");
        expect(content.text).toMatch(/^<!doctype html>/i);
        expect(content.text).toContain('<div id="root"></div>');
      });

      it("is self-contained: its script is inlined and it loads nothing from elsewhere", async () => {
        const { text } = await read(widget.uri);
        // The frame's security policy blocks outside scripts, so one would leave it blank.
        expect(text).not.toMatch(/<script[^>]+\bsrc=/i);
        expect(text).not.toMatch(/<link[^>]+\bhref=/i);
        expect(text).toMatch(/<script type="module"[^>]*>[\s\S]{1000,}<\/script>/);
      });

      it("stays within the size the step plans for (about 450 KB, 126 KB compressed)", async () => {
        const { text } = await read(widget.uri);
        // React and the MCP Apps client are most of it. A big jump means something heavy
        // slipped into the bundle: find it before it ships in every tool call.
        expect(text.length).toBeLessThan(600 * 1024);
      });
    });
  }
});
