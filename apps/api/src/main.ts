import { existsSync, readFileSync } from "fs";
import { resolve } from "path";
import { initSentry } from "./instrument";
import { publicUrlError } from "./common/helpers/public-url";

// Load root .env before NestJS bootstraps (Turbo runs from apps/api/)
function loadEnv(filePath: string) {
  if (!existsSync(filePath)) return;
  for (const line of readFileSync(filePath, "utf-8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq);
    if (process.env[key] !== undefined) continue; // don't override existing
    let val = trimmed.slice(eq + 1);
    const quote = val[0];
    if (quote === '"' || quote === "'") {
      const endIdx = val.indexOf(quote, 1);
      if (endIdx !== -1) val = val.slice(1, endIdx);
      else val = val.slice(1);
    } else {
      // Strip inline comments for unquoted values
      const hashIdx = val.indexOf(" #");
      if (hashIdx !== -1) val = val.slice(0, hashIdx).trim();
    }
    process.env[key] = val;
  }
}
loadEnv(resolve(process.cwd(), "../../.env"));
loadEnv(resolve(process.cwd(), ".env"));

// Initialize Sentry after env vars are loaded and before NestJS bootstrap
initSentry();

const required = ["DATABASE_URL", "BETTER_AUTH_SECRET"];
for (const key of required) {
  if (!process.env[key]) {
    console.error(`Missing required environment variable: ${key}`);
    process.exit(1);
  }
}

const urlError: string | null = publicUrlError();
if (urlError) {
  console.error(`FATAL: ${urlError}`);
  process.exit(1);
}

// Auth secret validation
const DEFAULT_SECRET = "change-me-in-production";
const authSecret = process.env.BETTER_AUTH_SECRET!;
const isProduction = process.env.NODE_ENV === "production";

if (isProduction) {
  if (authSecret === DEFAULT_SECRET) {
    console.error(
      "FATAL: BETTER_AUTH_SECRET is set to the default value. " +
        "You must change it before running in production.",
    );
    process.exit(1);
  }
  if (authSecret.length < 32) {
    console.error(
      "FATAL: BETTER_AUTH_SECRET must be at least 32 characters in production. " +
        `Current length: ${authSecret.length}`,
    );
    process.exit(1);
  }
} else {
  if (authSecret === DEFAULT_SECRET) {
    console.warn(
      "WARNING: BETTER_AUTH_SECRET is set to the default value. " +
        "Change it before deploying to production.",
    );
  }
}

import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { ValidationPipe } from "@nestjs/common";
import type { CorsOptionsDelegate } from "@nestjs/common/interfaces/external/cors-options.interface";
import { json, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { isPublicOAuthPath } from "./common/helpers/public-oauth-cors";
import { Logger } from "nestjs-pino";
import type { NestExpressApplication } from "@nestjs/platform-express";
import cookieParser from "cookie-parser";
import compression from "compression";
import helmet from "helmet";
import { shouldCompress } from "./common/helpers/http-cache";

async function bootstrap() {
  const app: NestExpressApplication = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    rawBody: true,
  });
  app.useLogger(app.get(Logger));
  // Express's 100kb default is too small for a long client form: up to 50 answers of 10,000
  // characters each, which is about 2mb of JSON in the worst case (multi-byte text). Only the
  // forms routes (all signed in) get the bigger limit; the default parser skips what's parsed here.
  // Wrapped because Nest skips its own JSON parser when a middleware named `jsonParser` is
  // already registered, which would leave every other route without a parsed body.
  const formsJsonParser: RequestHandler = json({ limit: "2mb" });
  app.use("/api/forms", (req: Request, res: Response, next: NextFunction) => formsJsonParser(req, res, next));

  // Trust reverse proxies (Cloud Run, Firebase Hosting, Caddy) so that
  // req.protocol reflects the original HTTPS and cookies set correctly.
  const expressApp = app.getHttpAdapter().getInstance();
  expressApp.set("trust proxy", true);

  app.use(cookieParser());
  app.use(compression({ filter: shouldCompress }));

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", "data:", "blob:"],
          connectSrc: ["'self'", process.env.WEB_URL || "http://localhost:3000"],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: "cross-origin" },
    }),
  );

  // CORS is decided per route. The public OAuth surface (dynamic client
  // registration, the token endpoint and the discovery documents) must be
  // reachable by browser-based MCP clients on any origin, so it answers with
  // a wildcard and no credentials. Everything else stays first-party only:
  // the single web origin, with credentials. Preflights are answered by this
  // middleware before routing, which is why the decision lives here and not
  // in the controllers.
  const webOrigin: string = process.env.WEB_URL || "http://localhost:3000";
  const corsDelegate: CorsOptionsDelegate<Request> = (req, callback) => {
    if (isPublicOAuthPath(req.originalUrl || req.url || "")) {
      callback(null, { origin: "*", credentials: false });
      return;
    }
    callback(null, { origin: webOrigin, credentials: true });
  };
  app.enableCors(corsDelegate);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // OAuth discovery documents must live at the origin root, not under /api.
  app.setGlobalPrefix("api", {
    exclude: [
      ".well-known/oauth-authorization-server",
      ".well-known/oauth-authorization-server/api/auth",
      ".well-known/oauth-protected-resource",
      ".well-known/oauth-protected-resource/api/mcp",
    ],
  });

  const port = process.env.PORT || 3001;
  await app.listen(port);
  app.get(Logger).log(`Atrium API running on http://localhost:${port}`);
}

bootstrap();
