// ─── TAD DOOH Player — KillSwitch Enforcement ───
// Applies directives from the session-validated SyncManager only.
// Persists state to localStorage for offline resilience.
// Displays full-screen overlay blocking all content playback.

export class KillSwitchEnforcer {
  private active: boolean = false;
  private overlay: HTMLElement | null = null;
  private reasonEl: HTMLElement | null = null;

  constructor() {
    this.overlay = document.getElementById("tad-killswitch-overlay");
    this.reasonEl = document.getElementById("tad-killswitch-reason");
  }

  init(): void {
    // C5/R3: No auto-levantar por TTL local. Antes, un flag con timestamp
    // >24h se borraba aquí → evasión del kill-switch tras 24h offline.
    // Ahora el bloqueo persiste hasta que el SERVIDOR confirme la liberación
    // (killSwitch:false / blocked:false en device/sync o /sync/:id).
    const cached = localStorage.getItem("TAD_KILLSWITCH_ACTIVE");
    if (cached) {
      try {
        const data = JSON.parse(cached);
        if (data && data.reason) {
          this.activate(data.reason);
        } else {
          localStorage.removeItem("TAD_KILLSWITCH_ACTIVE");
        }
      } catch {
        localStorage.removeItem("TAD_KILLSWITCH_ACTIVE");
      }
    }

  }

  isActive(): boolean {
    return this.active;
  }

  activate(reason: string): void {
    this.active = true;
    window.tadKillSwitchActive = true;

    localStorage.setItem(
      "TAD_KILLSWITCH_ACTIVE",
      JSON.stringify({
        reason,
        timestamp: Date.now(),
      }),
    );

    if (this.overlay) this.overlay.style.display = "block";
    if (this.reasonEl) this.reasonEl.textContent = `Motivo: ${reason}`;

    const player = document.getElementById("tad-player") as HTMLVideoElement;
    if (player) player.pause();

    window.dispatchEvent(
      new CustomEvent("TAD_UI_TOAST", {
        detail: "KILLSWITCH ACTIVO — SUSCRIPCION PENDIENTE",
      }),
    );
  }

  deactivate(): void {
    this.active = false;
    window.tadKillSwitchActive = false;
    localStorage.removeItem("TAD_KILLSWITCH_ACTIVE");

    if (this.overlay) this.overlay.style.display = "none";
  }
}
