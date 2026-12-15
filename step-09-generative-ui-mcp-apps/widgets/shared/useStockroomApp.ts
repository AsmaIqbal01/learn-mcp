import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import type { App } from "@modelcontextprotocol/ext-apps";
import { useState } from "react";

// What a widget gets from the host: the arguments the model called the tool with, the
// tool's result (its structuredContent, or an error) and the connected App, for calling
// tools back.
export interface WidgetState<T> {
  app: App | null;
  // The tool call's arguments; undefined until the host sends them.
  input: Record<string, unknown> | undefined;
  // Null until the host sends the tool's result.
  result: T | null;
  // A connection failure, or the tool returning an error, in words for the user.
  error: string | null;
}

// The text of a tool's error result, which already tells the user what to do next.
export function errorText(content: { type: string }[] | undefined): string {
  const text = content?.find((part): part is { type: "text"; text: string } => part.type === "text");
  return text?.text ?? "The tool returned an error.";
}

// Connects a widget to the host with the standard MCP Apps API only (no Claude- or
// ChatGPT-specific calls), so the same widget works in both. It also adopts the host's
// theme, colours and fonts, and lets the frame grow with its content.
export function useStockroomApp<T>(name: string): WidgetState<T> {
  const [input, setInput] = useState<Record<string, unknown> | undefined>(undefined);
  const [result, setResult] = useState<T | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);

  const { app, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    autoResize: true,
    // Handlers go in before the connection opens, so the first input and result aren't
    // missed. A tool the widget calls itself (app.callServerTool) returns its result
    // directly and doesn't come through here.
    onAppCreated: (created) => {
      created.ontoolinput = ({ arguments: args }) => setInput(args);
      created.ontoolresult = ({ structuredContent, isError, content }) => {
        if (isError) {
          setToolError(errorText(content));
          return;
        }
        setToolError(null);
        // structuredContent matches the tool's outputSchema, checked on the server.
        setResult((structuredContent ?? null) as T | null);
      };
    },
  });

  useHostStyles(app, app?.getHostContext());

  return { app, input, result, error: error ? `Couldn't connect to the chat: ${error.message}` : toolError };
}
