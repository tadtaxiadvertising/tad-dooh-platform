/** Each acquisition owns a distinct URL until its consumer releases it. */
export class MediaSourceRegistry {
  private readonly owned = new Set<string>();

  acquire(blob: Blob): string {
    const source = URL.createObjectURL(blob);
    this.owned.add(source);
    return source;
  }

  release(source: string): void {
    if (!this.owned.delete(source)) return;
    URL.revokeObjectURL(source);
  }
}
