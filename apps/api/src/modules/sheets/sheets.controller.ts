import {
  Controller,
  Post,
  Get,
  Param,
  ServiceUnavailableException,
} from "@nestjs/common";
import { SheetsService } from "./sheets.service";
import { Roles, UserRole } from "../auth/decorators/roles.decorator";

@Controller("sheets")
export class SheetsController {
  constructor(private readonly sheetsService: SheetsService) {}

  /**
   * TAD-SRE: Disparador manual de sincronización masiva a la DB secundaria.
   */
  @Post("sync")
  @Roles(UserRole.ADMIN)
  async syncAll() {
    return this.sheetsService.syncAllTables();
  }

  /**
   * TAD-SRE: Fallback Report - Obtiene los datos del Dashboard directo desde Google Sheets.
   */
  @Get("report")
  @Roles(UserRole.ADMIN)
  async getReport() {
    const data = await this.sheetsService.getSecondaryDBData();
    if (!data) return { error: "Service Unavailable or Sheet Empty" };
    return data;
  }

  /**
   * Legacy secondary-storage invoices cannot establish driver, period,
   * or canonical settlement evidence. Never issue a synthetic document.
   */
  @Get("invoice/:driverId")
  @Roles(UserRole.ADMIN)
  async downloadInvoice(@Param("driverId") _driverId: string): Promise<never> {
    throw new ServiceUnavailableException(
      "DRIVER_SETTLEMENT_CANONICAL_SOURCE_REQUIRED",
    );
  }
}
