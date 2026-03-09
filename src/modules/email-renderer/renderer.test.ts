import {
  extractVariables,
  markdownToHtml,
  renderEmail,
  renderTemplate,
  validateVariables,
  wrapEmailHtml
} from "./renderer";

describe("email renderer", () => {
  it("renders markdown and strips scripts", () => {
    const html = markdownToHtml("# Hello\n<script>alert('x')</script>");
    expect(html).toContain("<h1>Hello</h1>");
    expect(html).not.toContain("<script");
  });

  it("strips iframes, svg/onload, and single-quoted event handlers", () => {
    const iframe = markdownToHtml('<iframe src="https://evil.com"></iframe>');
    expect(iframe).not.toContain("<iframe");

    const svg = markdownToHtml('<svg onload="alert(1)">');
    expect(svg).not.toContain("onload");

    const singleQuote = markdownToHtml("<div onmouseover='alert(1)'>hover</div>");
    expect(singleQuote).not.toContain("onmouseover");
  });

  it("escapes template values by default", () => {
    const output = renderTemplate("Hello {{name}}", { name: '<img src=x onerror=1>' });
    expect(output).toContain("&lt;img");
    expect(output).not.toContain("<img");
  });

  it("extracts and validates variables", () => {
    expect(extractVariables("Hi {{first_name}} {{last_name}}")).toEqual(["first_name", "last_name"]);
    expect(validateVariables("Hi {{first_name}} {{last_name}}", { first_name: "A" })).toEqual({
      valid: false,
      missing: ["last_name"]
    });
  });

  it("wraps html with unsubscribe footer", () => {
    const html = wrapEmailHtml("<p>Body</p>", { unsubscribeUrl: "https://app.test/unsub" });
    expect(html).toContain("<p>Body</p>");
    expect(html).toContain("To unsubscribe");
  });

  it("uses default value when variable is missing", () => {
    const output = renderTemplate('Hello {{first_name | default: "there"}}', {});
    expect(output).toBe("Hello there");
  });

  it("uses variable value when present (ignores default)", () => {
    const output = renderTemplate('Hello {{first_name | default: "there"}}', { first_name: "Sam" });
    expect(output).toBe("Hello Sam");
  });

  it("extracts variables with default syntax", () => {
    const vars = extractVariables('Hi {{first_name | default: "there"}} {{last_name}}');
    expect(vars).toEqual(["first_name", "last_name"]);
  });

  it("renders full email pipeline", () => {
    const rendered = renderEmail(
      {
        subject: "Hello {{first_name}}",
        preheader: "Notice for {{first_name}}",
        bodyMarkdown: "Hi **{{first_name}}**"
      },
      {
        email: "test@example.com",
        unsubscribeUrl: "https://app.test/unsub/1",
        variables: { first_name: "Sam" }
      }
    );

    expect(rendered.subject).toBe("Hello Sam");
    expect(rendered.preheader).toBe("Notice for Sam");
    expect(rendered.html).toContain("<strong>Sam</strong>");
    expect(rendered.html).toContain("unsub/1");
  });
});
