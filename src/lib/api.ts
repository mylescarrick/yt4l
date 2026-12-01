// A response the server answered, as opposed to a network failure (a TypeError from fetch).
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options)
  if (!response.headers.get("Content-Type")?.includes("application/json"))
    throw new ApiError(
      "Your session may have expired. Reload this page to sign in.",
      response.status,
    )
  const data = await response.json()
  if (!response.ok)
    throw new ApiError(
      (data as { error?: string }).error || "Unable to complete this request. Please try again.",
      response.status,
    )
  return data as T
}
