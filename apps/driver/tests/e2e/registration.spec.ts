import { expect, test } from "@playwright/test";

test.describe("Driver registration public routing", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("an anonymous visitor can open the canonical registration page", async ({
    page,
  }) => {
    const response = await page.goto("/register");

    expect(response?.ok()).toBeTruthy();
    await expect(page).toHaveURL(/\/register$/);
    await expect(
      page.getByRole("heading", { name: "Únete a la red TAD" }),
    ).toBeVisible();
  });

  test("the driver login CTA targets the canonical registration page", async ({
    page,
  }) => {
    await page.goto("/driver/login");

    await expect(
      page.getByRole("link", { name: "Crear cuenta" }),
    ).toHaveAttribute("href", "/register");
  });

  test("the driver dashboard remains protected for anonymous visitors", async ({
    page,
  }) => {
    await page.goto("/driver/dashboard");

    await expect(page).toHaveURL(/\/driver\/login(?:\?.*)?$/);
  });

  test("preserves values while moving through the three registration steps", async ({
    page,
  }) => {
    await page.goto("/register");

    await page.getByLabel("Nombre completo").fill("María Conductora");
    await page.getByLabel("Teléfono").fill("8095550101");
    await page.getByRole("button", { name: "Continuar" }).click();

    await page.getByLabel("Modelo del vehículo").fill("Toyota Prius");
    await page.getByLabel("Placa").fill("A123456");
    await page.getByRole("button", { name: "Continuar" }).click();
    await page.getByRole("button", { name: "Atrás" }).click();

    await expect(page.getByLabel("Modelo del vehículo")).toHaveValue(
      "Toyota Prius",
    );
    await expect(page.getByLabel("Placa")).toHaveValue("A123456");
    await page.getByRole("button", { name: "Atrás" }).click();
    await expect(page.getByLabel("Nombre completo")).toHaveValue(
      "María Conductora",
    );
    await expect(page.getByLabel("Teléfono")).toHaveValue("8095550101");
  });

  test("supports Enter and does not skip steps on repeated submit events", async ({
    page,
  }) => {
    await page.goto("/register");
    await page.getByLabel("Nombre completo").fill("María Conductora");
    await page.getByLabel("Teléfono").fill("8095550101");
    await page.getByLabel("Teléfono").press("Enter");

    await expect(page.getByLabel("Modelo del vehículo")).toBeVisible();
    await page.getByLabel("Placa").press("Enter");
    await expect(page.getByLabel("Modelo del vehículo")).toBeFocused();
    await expect(page.getByLabel("Modelo del vehículo")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await expect(page.getByLabel("Placa")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await page.getByLabel("Modelo del vehículo").fill("Toyota Prius");
    await page.getByLabel("Placa").fill("A123456");
    await page.locator("form").evaluate((form: HTMLFormElement) => {
      form.requestSubmit();
      form.requestSubmit();
    });
    await expect(page.getByLabel("Confirmar contraseña")).toBeVisible();
  });

  test("ignores consecutive registration submissions before loading renders", async ({
    page,
  }) => {
    let requestCount = 0;
    await page.route("**/api/proxy/auth/driver/register", async (route) => {
      requestCount += 1;
      await route.fulfill({ status: 201, body: "{}" });
    });

    await page.goto("/register");
    await page.getByLabel("Nombre completo").fill("María Conductora");
    await page.getByLabel("Teléfono").fill("8095550101");
    await page.locator("form").evaluate((form: HTMLFormElement) => {
      form.requestSubmit();
      form.requestSubmit();
    });
    await expect(page.getByLabel("Modelo del vehículo")).toBeVisible();
    await page.getByLabel("Modelo del vehículo").fill("Toyota Prius");
    await page.getByLabel("Placa").fill("A123456");
    await page.getByRole("button", { name: "Continuar" }).click();
    await page.locator('input[name="password"]').fill("SafePass123");
    await page.getByLabel("Confirmar contraseña").fill("SafePass123");
    await page.locator("form").evaluate((form: HTMLFormElement) => {
      form.requestSubmit();
      form.requestSubmit();
    });

    await expect(page.getByRole("status")).toContainText("pendiente");
    expect(requestCount).toBe(1);
  });

  test("shows step progress, focus and password visibility", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto("/register");
    const progress = page.getByRole("progressbar");
    const steps = page.getByRole("list", { name: "Pasos del registro" });
    const current = steps.locator('[aria-current="step"]');
    await expect(progress).toHaveAttribute("aria-valuenow", "0");
    await expect(current).toHaveText("Tu perfil");

    await page.getByLabel("Nombre completo").fill("María Conductora");
    await page.getByLabel("Teléfono").fill("8095550101");
    await page.getByRole("button", { name: "Continuar" }).click();
    await expect(
      page.getByRole("heading", { name: "Cuéntanos sobre tu vehículo" }),
    ).toBeFocused();
    await expect(progress).toHaveAttribute("aria-valuenow", "1");
    await expect(current).toHaveText("Tu vehículo");

    await page.getByLabel("Modelo del vehículo").fill("Toyota Prius");
    await page.getByLabel("Placa").fill("A123456");
    await page.getByRole("button", { name: "Continuar" }).click();
    await expect(
      page.getByRole("heading", { name: "Protege tu cuenta" }),
    ).toBeFocused();
    await expect(progress).toHaveAttribute("aria-valuenow", "2");
    await expect(current).toHaveText("Seguridad");
    const password = page.locator('input[name="password"]');
    const confirmation = page.getByLabel("Confirmar contraseña");
    const visibility = page.getByRole("checkbox", {
      name: "Mostrar contraseñas",
    });
    await password.fill("SafePass123");
    await confirmation.fill("SafePass123");
    await expect(password).toHaveAttribute("type", "password");
    await expect(confirmation).toHaveAttribute("type", "password");
    await visibility.check();
    await expect(password).toHaveAttribute("type", "text");
    await expect(confirmation).toHaveAttribute("type", "text");
    await page.getByRole("button", { name: "Atrás" }).click();
    await page.getByRole("button", { name: "Continuar" }).click();
    await expect(visibility).not.toBeChecked();
    await expect(password).toHaveAttribute("type", "password");
    await expect(password).toHaveValue("SafePass123");
    await expect(confirmation).toHaveValue("SafePass123");
    expect(
      await page.locator("main").evaluate((main) => {
        return main.scrollWidth <= main.clientWidth;
      }),
    ).toBeTruthy();
  });

  test("shows and clears individual errors before advancing", async ({
    page,
  }) => {
    let requestCount = 0;
    await page.route("**/api/proxy/auth/driver/register", async (route) => {
      requestCount += 1;
      await route.fulfill({ status: 201, body: "{}" });
    });

    await page.goto("/register");
    const name = page.getByLabel("Nombre completo");
    const phone = page.getByLabel("Teléfono");
    await page.getByRole("button", { name: "Continuar" }).click();
    await expect(name).toBeFocused();
    await expect(name).toHaveAccessibleDescription(
      "Escribe tu nombre completo.",
    );
    await expect(phone).toHaveAccessibleDescription("Escribe tu teléfono.");
    await name.fill("María Conductora");
    await expect(name).not.toHaveAttribute("aria-invalid", "true");
    await expect(phone).toHaveAttribute("aria-invalid", "true");
    await phone.fill("8095550101");
    await expect(phone).not.toHaveAttribute("aria-invalid", "true");
    await page.getByRole("button", { name: "Continuar" }).click();
    await page.getByLabel("Modelo del vehículo").fill("Toyota Prius");
    await page.getByLabel("Placa").fill("A123456");
    await page.getByRole("button", { name: "Continuar" }).click();

    const password = page.locator('input[name="password"]');
    const confirmation = page.getByLabel("Confirmar contraseña");
    await password.fill("12345");
    await confirmation.fill("12345");
    await page.getByRole("button", { name: "Crear cuenta" }).click();
    await expect(password).toBeFocused();
    await expect(password).toHaveAccessibleDescription(
      "Usa al menos 6 caracteres.",
    );
    await password.fill("123456");
    await expect(password).not.toHaveAttribute("aria-invalid", "true");
    await expect(confirmation).toHaveAccessibleDescription(
      "Las contraseñas no coinciden.",
    );
    await confirmation.fill("123456");
    await expect(confirmation).not.toHaveAttribute("aria-invalid", "true");
    expect(requestCount).toBe(0);
  });

  test("rejects mismatched passwords without sending a request", async ({
    page,
  }) => {
    let requestCount = 0;
    await page.route("**/api/proxy/auth/driver/register", async (route) => {
      requestCount += 1;
      await route.fulfill({ status: 201, body: "{}" });
    });

    await page.goto("/register");
    await page.getByLabel("Nombre completo").fill("María Conductora");
    await page.getByLabel("Teléfono").fill("8095550101");
    await page.getByRole("button", { name: "Continuar" }).click();
    await page.getByLabel("Modelo del vehículo").fill("Toyota Prius");
    await page.getByLabel("Placa").fill("A123456");
    await page.getByRole("button", { name: "Continuar" }).click();
    await page.locator('input[name="password"]').fill("SafePass123");
    await page.getByLabel("Confirmar contraseña").fill("Different123");
    await page.getByRole("button", { name: "Crear cuenta" }).click();

    await expect(page.locator('p[role="alert"]')).toContainText(
      "Las contraseñas no coinciden",
    );
    expect(requestCount).toBe(0);
  });

  test("sends the existing payload once and reports a pending approval", async ({
    page,
  }) => {
    const requests: Record<string, unknown>[] = [];
    await page.route("**/api/proxy/auth/driver/register", async (route) => {
      requests.push(route.request().postDataJSON());
      await route.fulfill({ status: 201, body: "{}" });
    });

    await page.goto("/register");
    await page.getByLabel("Nombre completo").fill("María Conductora");
    await page.getByLabel("Teléfono").fill("8095550101");
    await page.getByRole("button", { name: "Continuar" }).click();
    await page.getByLabel("Modelo del vehículo").fill("Toyota Prius");
    await page.getByLabel("Placa").fill("A123456");
    await page.getByRole("button", { name: "Continuar" }).click();
    await page.locator('input[name="password"]').fill("SafePass123");
    await page.getByLabel("Confirmar contraseña").fill("SafePass123");
    await page.getByRole("button", { name: "Crear cuenta" }).click();

    await expect(page.getByRole("status")).toContainText("pendiente");
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0]).toEqual({
      name: "María Conductora",
      phone: "8095550101",
      password: "SafePass123",
      vehicleModel: "Toyota Prius",
      licensePlate: "A123456",
    });
  });

  test("shows a backend error and remains recoverable", async ({ page }) => {
    await page.route("**/api/proxy/auth/driver/register", async (route) => {
      await route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ message: "El teléfono ya está registrado." }),
      });
    });

    await page.goto("/register");
    await page.getByLabel("Nombre completo").fill("María Conductora");
    await page.getByLabel("Teléfono").fill("8095550101");
    await page.getByRole("button", { name: "Continuar" }).click();
    await page.getByLabel("Modelo del vehículo").fill("Toyota Prius");
    await page.getByLabel("Placa").fill("A123456");
    await page.getByRole("button", { name: "Continuar" }).click();
    await page.locator('input[name="password"]').fill("SafePass123");
    await page.getByLabel("Confirmar contraseña").fill("SafePass123");
    await page.getByRole("button", { name: "Crear cuenta" }).click();

    await expect(page.locator('p[role="alert"]')).toContainText(
      "El teléfono ya está registrado",
    );
    await expect(
      page.getByRole("button", { name: "Crear cuenta" }),
    ).toBeEnabled();
  });
});
