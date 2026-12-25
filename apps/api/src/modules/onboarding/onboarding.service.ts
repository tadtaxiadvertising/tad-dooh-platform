// apps/api/src/modules/onboarding/onboarding.service.ts
import {
  Injectable,
  Logger,
  ConflictException,
  BadRequestException,
  InternalServerErrorException,
  UnauthorizedException,
  ForbiddenException,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { SupabaseService } from "../supabase/supabase.service";
import * as bcrypt from "bcrypt";
import { isEmail } from "class-validator";
import { createHash } from "node:crypto";
import type { User } from "@supabase/supabase-js";
import {
  BCRYPT_ROUNDS,
  BUSINESS_RULES,
} from "../../common/constants/business-rules";

import { OnboardAdvertiserDto } from "./dto/onboard-advertiser.dto";
import { OnboardAdvertiserQuoteDto } from "./dto/onboard-advertiser-quote.dto";
import { CompleteOAuthAdvertiserProfileDto } from "./dto/complete-oauth-advertiser-profile.dto";
import { calculateAdvertiserOffer } from "@tad/impact-calculator";

// Correlate trusted server-side provider evidence, never caller metadata.
function matchesNewAdvertiserIdentity(
  user: User | null | undefined,
  email: string,
  correlation: string,
  subject?: string,
): user is User {
  return (
    !!user &&
    typeof user.id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
      user.id,
    ) &&
    (subject === undefined || user.id === subject) &&
    user.email === email &&
    user.is_anonymous === false &&
    user.email_confirmed_at == null &&
    !user.phone &&
    user.phone_confirmed_at == null &&
    user.app_metadata?.role === "ADVERTISER" &&
    user.app_metadata?.tad_onboarding_reservation === correlation &&
    user.app_metadata?.entityId == null &&
    user.app_metadata?.tad_driver_registration === undefined &&
    user.app_metadata?.tad_driver_activation === undefined
  );
}

@Injectable()
// TAD DOOH v12.1 - Atomic Onboarding (30s Frequency Policy)
export class OnboardingService {
  private readonly logger = new Logger(OnboardingService.name);

  constructor(
    private prisma: PrismaService,
    private supabaseService: SupabaseService,
  ) {}

  /**
   * Price decisions are based solely on a driver actually found in PostgreSQL.
   * Never trust "discount", "eligible" or "budget" fields submitted by clients.
   */
  private async verifiedOffer(data: OnboardAdvertiserQuoteDto) {
    const { referralCode, expectedScreens, campaignMonths, includeProduction } =
      data;
    if (
      !Number.isSafeInteger(expectedScreens) ||
      expectedScreens < 1 ||
      expectedScreens > 100 ||
      !Number.isSafeInteger(campaignMonths ?? 1) ||
      (campaignMonths ?? 1) < 1 ||
      (campaignMonths ?? 1) > 12 ||
      (includeProduction !== undefined &&
        typeof includeProduction !== "boolean")
    ) {
      throw new BadRequestException("Configuración de campaña no válida.");
    }
    if (
      referralCode !== undefined &&
      (typeof referralCode !== "string" ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(referralCode))
    ) {
      throw new BadRequestException("Código de conductor no válido.");
    }
    const referrer = referralCode
      ? await this.prisma.driver.findUnique({
          where: { referralCode },
          // Simulated/test fleet records cannot unlock financial offers.
          select: { id: true, isSimulated: true },
        })
      : null;
    if (referralCode && (!referrer || referrer.isSimulated)) {
      throw new BadRequestException("Código de conductor no válido.");
    }

    return {
      referrerId: referrer?.id ?? null,
      quote: calculateAdvertiserOffer({
        screens: expectedScreens,
        months: campaignMonths ?? 1,
        includeProduction: includeProduction ?? false,
        verifiedDriverCode: Boolean(referrer),
      }),
    };
  }

  async quoteAdvertiser(data: OnboardAdvertiserQuoteDto) {
    const { quote } = await this.verifiedOffer(data);
    return quote;
  }

  async onboardAdvertiser(data: OnboardAdvertiserDto, attemptKey?: unknown) {
    // Every public registration must have a durable single-use reservation.
    // Reject missing or malformed identifiers before touching either store.
    if (
      typeof attemptKey !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        attemptKey,
      )
    ) {
      throw new BadRequestException("Identificador de registro no válido.");
    }
    const {
      name,
      companyName,
      phone,
      password,
      budget,
      expectedScreens,
      targetCity,
      campaignMonths,
      includeProduction,
    } = data;

    // Normalize identity consistently across Prisma and Supabase Auth.
    // This also protects internal callers that bypass DTO validation.
    const email =
      typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
    if (!isEmail(email)) {
      throw new BadRequestException("El correo electrónico no es válido.");
    }

    if (typeof password !== "string" || password.length < 8) {
      throw new BadRequestException(
        "La contraseña debe tener al menos 8 caracteres.",
      );
    }

    // Also validate at the service boundary (jobs/internal callers bypass HTTP DTO validation).
    if (typeof budget !== "number" || !Number.isFinite(budget) || budget <= 0) {
      throw new BadRequestException(
        "El presupuesto debe ser un número positivo.",
      );
    }
    if (
      typeof expectedScreens !== "number" ||
      !Number.isInteger(expectedScreens) ||
      expectedScreens < 1
    ) {
      throw new BadRequestException(
        "La cantidad de pantallas debe ser un entero positivo.",
      );
    }

    // Resolve and price the offer BEFORE identity provisioning; invalid codes
    // must not create a Supabase user or a campaign.
    const { referrerId, quote } = await this.verifiedOffer(data);

    // Check if email already exists
    const existing = await this.prisma.advertiser.findUnique({
      where: { email },
    });
    if (existing) {
      throw new ConflictException(
        "Este correo electrónico ya está registrado.",
      );
    }

    // Dedicated namespace: never replay anonymous registration responses.
    // requestHash is a protocol sentinel, NOT a digest of personal data.
    const namespace = "public-advertiser-onboarding:single-use:v1";
    const reservationKey = createHash("sha256")
      .update(JSON.stringify([namespace, attemptKey.toLowerCase()]))
      .digest("hex");
    const reservationScope = {
      key: reservationKey,
      driverId: namespace,
      path: "/onboarding/advertiser",
      method: "POST",
      requestHash: createHash("sha256").update(namespace).digest("hex"),
    };
    try {
      await this.prisma.idempotencyKey.create({
        data: {
          ...reservationScope,
          isLocked: true,
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      });
    } catch (error) {
      if (
        error != null &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "P2002"
      ) {
        throw new ConflictException(
          "La solicitud ya fue iniciada. Comprueba su estado antes de registrarte nuevamente.",
        );
      }
      throw error;
    }

    // Create a unique Supabase Auth identity before the Prisma transaction.
    // Never reuse or overwrite an existing identity: this is a public endpoint.
    const admin = this.supabaseService.getClient().auth.admin;
    const { data: provisioned, error: provisionError } = await admin.createUser(
      {
        email,
        password,
        email_confirm: false,
        // Correlation survives a lost createUser response when Auth persisted
        // the identity. This is not a credential or authorization claim.
        app_metadata: {
          role: "ADVERTISER",
          tad_onboarding_reservation: reservationKey,
        },
      },
    );
    if (
      provisionError ||
      !matchesNewAdvertiserIdentity(provisioned?.user, email, reservationKey)
    ) {
      this.logger.warn("Advertiser Auth provisioning failed");
      throw new ConflictException(
        "No se pudo crear la identidad. Verifica si el correo ya está registrado.",
      );
    }
    const createdAuthUserId = provisioned.user.id;
    // A successful create response alone is not sufficient evidence of the
    // current subject. Keep the reservation locked on an uncertain lookup.
    const verifyCreatedIdentity = async (): Promise<boolean> => {
      try {
        const { data: current, error } =
          await admin.getUserById(createdAuthUserId);
        return (
          !error &&
          matchesNewAdvertiserIdentity(
            current?.user,
            email,
            reservationKey,
            createdAuthUserId,
          )
        );
      } catch {
        return false;
      }
    };
    if (!(await verifyCreatedIdentity())) {
      this.logger.warn("Advertiser Auth identity requires reconciliation");
      throw new ConflictException(
        "No pudimos confirmar la identidad. Verifica el estado de tu solicitud.",
      );
    }
    // The reservation is private durable evidence, not an authorization token.
    // If the write or its acknowledgement fails, do not enter commercial work.
    const createdReceipt = JSON.stringify({
      state: "AUTH_CREATED",
      authUserId: createdAuthUserId,
    });
    try {
      const recorded = await this.prisma.idempotencyKey.updateMany({
        where: {
          ...reservationScope,
          isLocked: true,
          response: null,
          responseHeaders: null,
        },
        data: { response: createdReceipt },
      });
      if (recorded.count !== 1) {
        throw new ConflictException("La reserva requiere reconciliación.");
      }
    } catch {
      this.logger.warn(
        "[ADVERTISER_ONBOARDING_RECONCILIATION_REQUIRED] reason=auth_evidence_write_unconfirmed",
      );
      throw new ConflictException(
        "No pudimos confirmar el registro. Verifica el estado de tu solicitud.",
      );
    }
    this.logger.log(
      "[ADVERTISER_ONBOARDING_AUTH_PROVISIONED] durable evidence recorded",
    );

    // Only an explicitly rejected transaction callback proves that this
    // request did not complete its database work. A rejected COMMIT response
    // can instead mean the transaction committed but acknowledgement was lost.
    let transactionWorkFailed = false;
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        try {
          // 1. Create Advertiser
          const hashedPassword = await bcrypt.hash(password, BCRYPT_ROUNDS);
          const advertiser = await tx.advertiser.create({
            data: {
              companyName,
              contactName: name,
              email,
              phone,
              password: hashedPassword,
              // NUEVO: Status de onboarding — no ACTIVE directo
              // Permite al dashboard detectar onboarding incompleto
              status: "PENDING_REVIEW",
              referredBy: referrerId,
            },
          });

          // 2. Create Initial Campaign (as an "Intent" or actual Campaign)
          const months = campaignMonths ?? 1;
          const targetImpressions = expectedScreens * 12500; // Estimación basada en screens
          const campaign = await tx.campaign.create({
            data: {
              name: `Lanzamiento - ${companyName}`,
              advertiser: companyName,
              advertiserId: advertiser.id,
              // Persist the authoritative pre-tax estimate, not a client budget.
              budget: quote.subtotal,
              targetImpressions,
              startDate: new Date(),
              endDate: new Date(
                new Date().setMonth(new Date().getMonth() + months),
              ),
              status: BUSINESS_RULES.STATUS.CAMPAIGN.PENDING_PAYMENT,
              active: false, // Inactiva hasta que se pague
              hasSeenTutorial: true,
              category: "General",
              targetCity: targetCity,
              // Se respeta la duración declarada por el anunciante
              campaignMonths: months,
              includeProduction: includeProduction ?? false,
            },
          });

          // 3. Register Video Metadata (The actual file upload happens on frontend to storage)
          if (data.fileMetadata) {
            await tx.video.create({
              data: {
                campaignId: campaign.id,
                title: data.fileMetadata.name,
                url: "PENDING_UPLOAD", // Placeholder, the frontend will handle upload to storage
                duration: 30, // Default duration per slot
                fileSize: data.fileMetadata.size,
                mimeType: data.fileMetadata.type,
              },
            });
          }

          // Commit the operation marker atomically with the business rows.
          // The anonymous endpoint never reads/replays this internal receipt.
          const committed = await tx.idempotencyKey.updateMany({
            where: {
              ...reservationScope,
              isLocked: true,
              response: createdReceipt,
              responseHeaders: null,
            },
            data: {
              isLocked: false,
              response: JSON.stringify({
                state: "COMMITTED",
                authUserId: createdAuthUserId,
                advertiserId: advertiser.id,
                campaignId: campaign.id,
              }),
            },
          });

          if (committed.count !== 1) {
            throw new ConflictException("La reserva requiere reconciliación.");
          }

          return {
            advertiserId: advertiser.id,
            campaignId: campaign.id,
            companyName: advertiser.companyName,
            quote,
          };
        } catch (error) {
          transactionWorkFailed = true;
          throw error;
        }
      });
      this.logger.log(
        `[ADVERTISER_ONBOARDING_COMMITTED] advertiserId=${result.advertiserId}`,
      );
      return result;
    } catch (error) {
      // Never delete the new identity when the transaction outcome is unknown.
      // Preserve the Auth user for a privileged reconciliation with PostgreSQL.
      if (!transactionWorkFailed) {
        this.logger.error(
          `[ADVERTISER_ONBOARDING_RECONCILIATION_REQUIRED] authUserId=${createdAuthUserId} reason=transaction_outcome_unknown`,
        );
        throw new InternalServerErrorException(
          "No pudimos confirmar el registro. Verifica el estado de tu solicitud antes de volver a registrarte.",
        );
      }

      // AUTH_CREATED is retained after rollback. Deleting a provider identity
      // would destroy the very evidence required for safe recovery and can
      // race with external identity changes. Reconciliation owns disposition.
      this.logger.error(
        "[ADVERTISER_ONBOARDING_RECONCILIATION_REQUIRED] reason=commercial_work_rejected",
      );
      this.logger.error("Advertiser onboarding transaction failed");
      if (
        error instanceof ConflictException ||
        error instanceof BadRequestException
      )
        throw error;
      throw new InternalServerErrorException(
        "No pudimos completar el registro. Verifica el estado de tu solicitud.",
      );
    }
  }

  /**
   * Idempotent PROFILE completion for an EXISTING verified Google OAuth
   * advertiser. This is not commercial approval, campaign creation, or payment.
   * Only PENDING_ONBOARDING can advance to PENDING_REVIEW.
   *
   * The identity is injected by the API's global authentication guard.
   */
  async completeOAuthAdvertiserProfile(
    identity: { role?: string; entityId?: string | null; email?: string },
    data: CompleteOAuthAdvertiserProfileDto,
  ) {
    if (
      identity?.role !== "ADVERTISER" ||
      typeof identity.entityId !== "string" ||
      !identity.entityId.trim() ||
      typeof identity.email !== "string" ||
      !identity.email.trim()
    ) {
      throw new UnauthorizedException("Sesión de anunciante inválida.");
    }

    const companyName =
      typeof data?.companyName === "string" ? data.companyName.trim() : "";
    const contactName =
      typeof data?.contactName === "string" ? data.contactName.trim() : "";
    const phone =
      data?.phone === undefined
        ? undefined
        : typeof data.phone === "string"
          ? data.phone.trim()
          : "";
    if (
      companyName.length < 2 ||
      companyName.length > 120 ||
      contactName.length < 2 ||
      contactName.length > 120 ||
      (phone !== undefined && !/^[+0-9 ()-]{7,25}$/.test(phone))
    ) {
      throw new BadRequestException("Los datos del perfil no son válidos.");
    }

    const where = { id: identity.entityId };
    const advertiser = await this.prisma.advertiser.findUnique({
      where,
      select: { id: true, email: true, status: true },
    });
    if (
      !advertiser ||
      advertiser.id !== identity.entityId ||
      advertiser.email.trim().toLowerCase() !==
        identity.email.trim().toLowerCase()
    ) {
      throw new UnauthorizedException("Sesión de anunciante inválida.");
    }
    if (advertiser.status === "PENDING_REVIEW") {
      // Safe retry: never create another identity or overwrite a submitted
      // profile. Approval remains reserved for an authorized operator.
      return { advertiserId: advertiser.id, status: "PENDING_REVIEW" as const };
    }
    if (advertiser.status !== "PENDING_ONBOARDING") {
      throw new ForbiddenException(
        "Esta cuenta no requiere completar el perfil.",
      );
    }

    const result = await this.prisma.advertiser.updateMany({
      where: { id: advertiser.id, status: "PENDING_ONBOARDING" },
      data: {
        companyName,
        contactName,
        ...(phone !== undefined ? { phone } : {}),
        status: "PENDING_REVIEW",
      },
    });
    if (result.count === 1) {
      return { advertiserId: advertiser.id, status: "PENDING_REVIEW" as const };
    }

    // Concurrent identical requests must not create duplicated accounts.
    const latest = await this.prisma.advertiser.findUnique({
      where,
      select: { status: true },
    });
    if (latest?.status === "PENDING_REVIEW") {
      return { advertiserId: advertiser.id, status: "PENDING_REVIEW" as const };
    }
    throw new ConflictException(
      "El estado de la cuenta cambió. Vuelve a iniciar sesión.",
    );
  }

  /**
   * Completar onboarding: marcar advertiser como ACTIVE tras finalizar wizard
   */
  async completeOnboarding(advertiserId: string) {
    const advertiser = await this.prisma.advertiser.findUnique({
      where: { id: advertiserId },
    });
    if (!advertiser) throw new Error("Anunciante no encontrado");

    if (advertiser.status === "ACTIVE") {
      return { advertiserId, status: "ACTIVE", message: "Ya estaba activo" };
    }

    return this.prisma.advertiser.update({
      where: { id: advertiserId },
      data: { status: "ACTIVE" },
    });
  }
}
