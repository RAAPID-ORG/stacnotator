# Deploying STACNotator for a team

This guide takes you from nothing to a multi-user instance: sign-in through
Firebase, the application on a host of your choice, a first administrator, and
control over who can register. To try STACNotator alone on your own machine you
need none of this; follow [Local development](../README.md#local-development).

The steps, in order:

1. [Set up Firebase](#1-set-up-firebase)
2. [Deploy the application](#2-deploy-the-application) on a server with Docker Compose, or on Azure
3. [Create the first administrator](#3-create-the-first-administrator)
4. [Restrict who can sign up](#4-restrict-who-can-sign-up) (optional)
5. [Add optional services](#5-add-optional-services): a hosted tiler, Earth Engine
6. [Check before going public](#6-check-before-going-public)

## 1. Set up Firebase

Every multi-user instance signs people in through
[Firebase Authentication](https://firebase.google.com/docs/auth). The built-in
local administrator of the development stack is refused in production.

1. Create a project in the [Firebase Console](https://console.firebase.google.com/)
   and register a web app under **Project settings > General**. Note its API
   key, auth domain, and project ID. These three values are public: they are
   compiled into the frontend.
2. Under **Authentication > Sign-in method**, enable Email/Password, Google, or
   both. People who register with email and password have to verify their
   address before STACNotator lets them in.
3. Under **Authentication > Settings > Authorized domains**, add the hostname
   your instance will be served from.
4. Under **Project settings > Service accounts**, generate a Firebase Admin SDK
   private key. This JSON file is a secret; keep it outside the repository.

You now hold four things the next step asks for: the API key, the auth domain,
the project ID, and the private key file.

## 2. Deploy the application

Pick one host. Both guides tell you where the four Firebase values go.

| Host                                     | Use it when                                                                                       | Guide                                  |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Docker Compose on one Linux server       | You have a server or virtual machine on any cloud or on premises and want the fewest moving parts | [compose/README.md](compose/README.md) |
| Azure Container Apps and Static Web Apps | You run on Azure and want managed PostgreSQL, Key Vault secrets and releases from GitHub Actions  | [azure/README.md](azure/README.md)     |

The Compose deployment is a single-host starting point, not a high-availability
setup. Azure is where the project itself runs, so that path is the most
exercised, and it expects the resource group, database, registry and Key Vault
to exist already.

Come back here once the application answers at your hostname.

## 3. Create the first administrator

Nobody is a platform administrator after a fresh deployment, and no setting
makes someone one. Open the application, register, verify your email if you
used email and password, and choose a username. Then promote that account from
where the backend runs.

Docker Compose, from the repository root on the host:

```bash
docker compose --env-file .env.production \
  -f docker-compose.prod.yml -f deployment/compose/compose.https.yml exec backend \
  python -m src.auth.grant_admin you@example.org
```

Azure, from a terminal logged in with `az login`:

```bash
az containerapp exec -n stacnotator-prod-backend -g <resource-group> \
  --command "python -m src.auth.grant_admin you@example.org"
```

The command changes exactly one existing account and prints which one. It
refuses an email nobody has signed in with. Reload the application: the sidebar
now shows **Platform admin**, where you approve organizations and grant further
administrators. Do not run the development seeding script against a production
database.

## 4. Restrict who can sign up

By default anyone who can sign in with Firebase gets an account. A new account
has no memberships and sees no projects, but it can request an organization.
To run an instance for a closed group, set:

```dotenv
REGISTRATION_MODE=invite
REGISTRATION_ALLOWED_DOMAINS=example.org
REGISTRATION_ALLOWED_EMAILS=first.admin@partner.example
```

With Docker Compose these go in `.env.production`; recreate the backend
afterwards (`up -d backend`). On Azure they are the GitHub Environment
variables `REGISTRATION_MODE` and `REGISTRATION_ALLOWED_DOMAINS` and the secret
`REGISTRATION_ALLOWED_EMAILS`, or the same names in `.env.deploy.<env>` for a
deploy from a laptop; they take effect on the next deploy.

In `invite` mode a first sign-in only creates an account when one of these holds:

- An organization or project admin has invited that email address (Members >
  Invite). The application sends no email, so tell the person to sign up with
  that address.
- The address is on a domain in `REGISTRATION_ALLOWED_DOMAINS`. The domain has
  to equal the whole part after the `@`, so `example.org` does not admit
  `sub.example.org`.
- The address is listed in `REGISTRATION_ALLOWED_EMAILS`. Use this for the first
  administrator, who has to sign in before anyone can invite.

Everyone else is told the instance is invite-only. Both lists only admit; they
grant no role.

What this setting does not do:

- It does not remove accounts that already exist. Review Platform admin > Users
  after switching from `open`.
- It does not stop a person from holding a Firebase account. To prevent that
  too, turn off "Enable create (sign-up)" under Authentication > Settings > User
  actions in the Firebase console and create the accounts there.
- It does not take access away later. There is no way yet to block an account:
  remove the person's memberships and disable their Firebase user.

## 5. Add optional services

The application runs without these; each one unlocks specific features.

- **Hosted tiler.** Microsoft Planetary Computer imagery with first-valid
  compositing needs no tiler. Other STAC catalogs, other compositing or masking,
  and COG overlays need [stacnotator-tiler](https://github.com/RAAPID-ORG/stacnotator-tiler).
  Its browser-facing URL has to use HTTPS and share the application's
  registrable domain (`tiler.example.org` beside `annotate.example.org`), with
  the same `TILER_TOKEN_SECRET` on both. The Azure deployment includes it; for
  Compose see [Optional imagery services](compose/README.md#optional-imagery-services).
  Background in [docs/tilers.md](../docs/tilers.md).
- **Earth Engine.** Time series and AlphaEarth embeddings need an
  [Earth Engine service account](https://developers.google.com/earth-engine/guides/service_account).
- **Paid imagery.** Planet and other commercial providers need their own keys
  and licenses. Organization admins store keys in the application; they are
  encrypted with `APIKEY_ENCRYPTION_SECRET`.

## 6. Check before going public

- The instance is served over HTTPS, and the database and backend ports are not
  reachable from outside.
- Every secret is unique to this deployment. The backend refuses to start in
  production with a development default.
- Backups of the database, the environment configuration, the credential files
  and `APIKEY_ENCRYPTION_SECRET` exist, and a restore has been tested. Losing
  the encryption secret makes stored provider keys unreadable.
- The [privacy policy](../frontend/src/features/legal/privacy.md) and
  [terms](../frontend/src/features/legal/terms.md) describe the project's own
  deployment. Replace them with notices that are correct for you as the operator.
- Imagery shown through the application stays under its provider's license,
  including on public visualizers.
