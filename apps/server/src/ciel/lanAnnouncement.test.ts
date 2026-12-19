import { describe, expect, it } from "vite-plus/test";

import { answerLanQuery } from "./lanAnnouncement.ts";

const server = { environmentId: "environment-1", port: 4773, hostName: "studio.local" };

describe("answerLanQuery", () => {
  it("answers an app's legacy unicast query with the server's port and echoes the query", () => {
    const questions = [{ name: "_ciel._tcp.local", type: "PTR" as const }];
    const response = answerLanQuery({ id: 7, questions }, 49152, server);

    expect(response).toMatchObject({
      id: 7,
      questions,
      answers: [{ type: "PTR", data: "environment-1._ciel._tcp.local", ttl: 10 }],
      additionals: [{ type: "SRV", data: { port: 4773, target: "studio.local" } }, { type: "TXT" }],
    });
  });

  it("ignores queries for other services", () => {
    const response = answerLanQuery(
      { id: 0, questions: [{ name: "_googlecast._tcp.local", type: "PTR" }] },
      5353,
      server,
    );

    expect(response).toBeNull();
  });
});
