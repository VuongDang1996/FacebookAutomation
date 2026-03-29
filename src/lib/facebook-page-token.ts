const GRAPH_BASE = "https://graph.facebook.com/v19.0";

interface FacebookPageAccount {
  id: string;
  name?: string;
  access_token?: string;
  tasks?: string[];
}

interface FacebookAccountsResponse {
  data?: FacebookPageAccount[];
}

export interface FacebookPageOption {
  id: string;
  name: string;
  accessToken: string;
  tasks: string[];
}

export interface ResolvedPageToken {
  accessToken: string;
  pageName?: string;
  source: "direct" | "resolved-from-user-token";
}

export async function listPagesForToken(inputToken: string): Promise<FacebookPageOption[]> {
  const params = new URLSearchParams({
    fields: "id,name,access_token,tasks",
    access_token: inputToken
  });

  const response = await fetch(`${GRAPH_BASE}/me/accounts?${params.toString()}`, {
    method: "GET",
    cache: "no-store"
  });

  if (!response.ok) {
    return [];
  }

  const json = (await response.json()) as FacebookAccountsResponse;

  return (json.data ?? [])
    .filter((entry): entry is Required<Pick<FacebookPageAccount, "id" | "access_token">> & FacebookPageAccount =>
      Boolean(entry.id && entry.access_token)
    )
    .map((entry) => ({
      id: entry.id,
      name: entry.name ?? entry.id,
      accessToken: entry.access_token,
      tasks: entry.tasks ?? []
    }));
}

export async function resolvePageAccessToken(pageId: string, inputToken: string): Promise<ResolvedPageToken> {
  try {
    const pages = await listPagesForToken(inputToken);
    const page = pages.find((entry) => entry.id === pageId);

    if (!page) {
      return {
        accessToken: inputToken,
        source: "direct"
      };
    }

    return {
      accessToken: page.accessToken,
      pageName: page.name,
      source: "resolved-from-user-token"
    };
  } catch {
    return {
      accessToken: inputToken,
      source: "direct"
    };
  }
}