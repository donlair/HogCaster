import { highestPriorityStatus } from "./manager";

describe("subscription status precedence", () => {
  it("prefers complained over all statuses", () => {
    const status = highestPriorityStatus(["subscribed", "complained", "unsubscribed"]);
    expect(status).toBe("complained");
  });

  it("prefers bounced over unsubscribed", () => {
    const status = highestPriorityStatus(["unsubscribed", "bounced", "subscribed"]);
    expect(status).toBe("bounced");
  });

  it("falls back to subscribed", () => {
    const status = highestPriorityStatus(["subscribed"]);
    expect(status).toBe("subscribed");
  });
});
