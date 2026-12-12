import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

// How the CIMD plugin downloads an AI app's Client ID Metadata Document (for ChatGPT,
// https://chatgpt.com/oauth/client.json). The client_id is a URL anyone can choose, so
// this is the one place our server fetches a URL that an outsider picked.
//
// The plugin asks the fetcher for three guarantees. On Workers:
// - Refuse redirects: we pass redirect "manual", so a 301/302/303/307/308 comes back
//   to the plugin as a response, which it rejects, instead of being followed to a
//   different URL. A 304 Not Modified isn't a redirect and passes through, which the
//   plugin needs when it revalidates a cached document with If-None-Match.
// - No private addresses, and resolve the host name only once: the plugin has already
//   refused a client_id that is an IP address or a private or local host name, and a
//   Worker's fetch leaves from Cloudflare's network, which can't reach a private network
//   behind it. Node's version of this fetcher (in @better-auth/cimd/node) pins DNS by
//   hand because a Node server sits inside such a network; a Worker doesn't.
// The plugin also limits the size of the response, the time a fetch may take, and how
// often it fetches, so this function only has to make the request.
export const fetchClientMetadataResource: ClientMetadataResourceFetch = (input, init) =>
  fetch(input, { ...init, redirect: "manual" });
