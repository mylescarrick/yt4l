export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options)
  if (!response.headers.get("Content-Type")?.includes("application/json"))
    throw new Error("Your session may have expired. Reload this page to sign in.")
  const data = await response.json()
  if (!response.ok)
    throw new Error(
      (data as { error?: string }).error || "Unable to complete this request. Please try again.",
    )
  return data as T
}
