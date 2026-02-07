export interface RenderRecipient {
  email: string;
  unsubscribeUrl?: string;
  variables: Record<string, string | number | boolean | null | undefined>;
}

export interface RenderBroadcast {
  subject: string;
  preheader?: string;
  bodyMarkdown?: string;
  bodyHtml?: string;
}

export interface RenderedEmail {
  subject: string;
  preheader?: string;
  html: string;
}
