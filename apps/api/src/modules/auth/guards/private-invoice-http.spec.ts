import {
  Controller,
  Get,
  INestApplication,
  Injectable,
  NotFoundException,
  Header,
  Param,
  Req,
  UseGuards,
} from "@nestjs/common";
import { PassportStrategy } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { JwtService } from "@nestjs/jwt";
import { ExtractJwt, Strategy } from "passport-jwt";
import { randomBytes } from "node:crypto";
import { AddressInfo } from "node:net";
import { JwtAuthGuard } from "./jwt-auth.guard";
import { RolesGuard } from "./roles.guard";
import { TenantGuard } from "./tenant.guard";
import { Roles, UserRole } from "../decorators/roles.decorator";
import { issueDownload } from "../../../../scripts/private-invoice/private-invoice-contract";

const owner = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const invoice = "33333333-3333-4333-8333-333333333333";
const secret = randomBytes(32).toString("hex");
const jwt = new JwtService({ secret });
const sign = jest.fn(async () => {
  return (
    "https://storage.example.test/storage/v1/object/sign/invoices/" +
    owner +
    "/" +
    invoice +
    ".pdf?token=synthetic"
  );
});

@Injectable()
class FixtureStrategy extends PassportStrategy(Strategy, "jwt") {
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: secret,
      algorithms: ["HS256"],
    });
  }

  validate(payload: { role: string; entityId: string }) {
    return { role: payload.role, entityId: payload.entityId };
  }
}

@Controller("fixture")
@UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
@Roles(UserRole.ADVERTISER)
class FixtureController {
  @Get(":advertiserId/:invoiceId")
  @Header("Cache-Control", "no-store")
  async download(
    @Req() req: { user: { role: string; entityId: string } },
    @Param("advertiserId") advertiserId: string,
    @Param("invoiceId") invoiceId: string,
  ) {
    try {
      return {
        url: await issueDownload({
          principal: req.user,
          advertiserId,
          invoiceId,
          storageOrigin: "https://storage.example.test",
          repository: {
            findOwned: async (q) =>
              q.advertiserId === owner && q.invoiceId === invoice
                ? {
                    id: invoice,
                    advertiserId: owner,
                    documentPath: owner + "/" + invoice + ".pdf",
                    documentStatus: "READY",
                    documentSha256: "a".repeat(64),
                  }
                : null,
          },
          storage: {
            getBucket: async (id) => ({ id, public: false }),
            sign,
          },
        }),
      };
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "INVOICE_DOCUMENT_UNAVAILABLE"
      ) {
        throw new NotFoundException("Document unavailable");
      }
      throw error;
    }
  }
}

describe("Private invoice HTTP candidate (isolated)", () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [FixtureController],
      providers: [FixtureStrategy, JwtAuthGuard, RolesGuard, TenantGuard],
    }).compile();
    app = module.createNestApplication({ logger: false });
    await app.listen(0, "127.0.0.1");
    const address = app.getHttpServer().address() as AddressInfo;
    base = "http://127.0.0.1:" + address.port + "/fixture/";
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => sign.mockClear());

  const token = (role: string, entityId: string, expiresIn = 60) =>
    jwt.sign({ role, entityId }, { expiresIn });

  async function request(bearer?: string, tenant = owner, id = invoice) {
    return fetch(base + tenant + "/" + id, {
      headers: bearer ? { Authorization: "Bearer " + bearer } : {},
    });
  }

  it("allows the authenticated owner", async () => {
    const response = await request(token("ADVERTISER", owner));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      url: await sign.mock.results[0].value,
    });
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["anonymous", undefined, 401],
    ["invalid JWT", "invalid", 401],
    ["expired JWT", token("ADVERTISER", owner, -60), 401],
    ["driver", token("DRIVER", owner), 403],
    ["admin", token("ADMIN", owner), 403],
    ["other tenant", token("ADVERTISER", other), 401],
  ])("rejects %s before signing", async (_name, bearer, status) => {
    const response = await request(bearer);
    expect(response.status).toBe(status);
    expect(sign).not.toHaveBeenCalled();
  });

  it.each([other, "bad-id"])(
    "rejects unavailable invoice %s uniformly",
    async (id) => {
      const response = await request(token("ADVERTISER", owner), owner, id);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        statusCode: 404,
        message: "Document unavailable",
        error: "Not Found",
      });
      expect(sign).not.toHaveBeenCalled();
      },
  );
});
