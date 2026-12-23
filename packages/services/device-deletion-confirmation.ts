export async function confirmDeviceDeletion<T>(
  request: Promise<{ data: T }>,
): Promise<T> {
  const { data } = await request;
  if (
    typeof data !== "object" ||
    data === null ||
    !("success" in data) ||
    data.success !== true
  ) {
    throw new Error("No se confirmó la eliminación del dispositivo.");
  }
  return data;
}
