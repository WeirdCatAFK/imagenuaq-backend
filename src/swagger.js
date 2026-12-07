// The hand-written OpenAPI 3.1 description of the API. tests/docs.test.js fails when a mounted
// route is missing from it, so update it with every route change.

// Reusable error body. Every refusal in this API comes out of middlewares/errorHandler.js
// in this one shape, including the ones Express's body parser raises before our code runs.
// The `stack` field is present outside production only; it is documented because a client
// developer will see it locally and should know it is not part of the contract.
const errorSchema = {
  type: 'object',
  properties: {
    error: {
      type: 'object',
      properties: {
        message: { type: 'string' },
        stack: {
          type: 'string',
          description: 'Present only when NODE_ENV is not "production".',
        },
      },
      required: ['message'],
    },
  },
  required: ['error'],
};

/**
 * A refusal, as an inline response object. Written as a helper because every path needs
 * three or four of them and the difference between them is one sentence.
 */
const errorResponse = (description, example) => ({
  description,
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/Error' },
      ...(example ? { example: { error: { message: example } } } : {}),
    },
  },
});

/**
 * The same trade as errorResponse(), for the three shapes the areas and roles routes repeat
 * two dozen times between them. Written as helpers rather than as more literal objects
 * because the difference between any two of those operations is a sentence, and a document
 * where the boilerplate outweighs the content stops being read.
 */
const pathId = (name, description) => ({
  name,
  in: 'path',
  required: true,
  schema: { type: 'integer', minimum: 1 },
  description,
});

const jsonBody = (schema) => ({
  required: true,
  content: {
    'application/json': { schema: { $ref: `#/components/schemas/${schema}` } },
  },
});

const jsonResponse = (description, schema) => ({
  description,
  content: {
    'application/json': { schema: { $ref: `#/components/schemas/${schema}` } },
  },
});

/**
 * Most responses here are a single named key wrapping the record -- `{ area: {...} }`,
 * `{ roles: [...] }`. The envelope is deliberate: it leaves room to add a sibling field
 * without changing the type of the response body, which is what happened to
 * POST /api/users and its `inviteToken`.
 */
const wrapped = (description, key, schema, isArray = false) => ({
  description,
  content: {
    'application/json': {
      schema: {
        type: 'object',
        properties: {
          [key]: isArray
            ? { type: 'array', items: { $ref: `#/components/schemas/${schema}` } }
            : { $ref: `#/components/schemas/${schema}` },
        },
        required: [key],
      },
    },
  },
});

const UNAUTHORIZED = { $ref: '#/components/responses/Unauthorized' };
const FORBIDDEN = { $ref: '#/components/responses/Forbidden' };

/** The pending correction request every finance record carries. */
const CORRECTION_PROPERTIES = {
  correctionNote: { type: ['string', 'null'], readOnly: true, description: 'What finance asked to correct; cleared by any edit.' },
  correctionRequestedAt: { type: ['string', 'null'], format: 'date-time', readOnly: true },
  correctionRequestedBy: { type: ['integer', 'null'], readOnly: true },
};

/**
 * The identity a session carries. Deliberately the same five fields the JWT holds and
 * verifyToken() returns, because that is what `req.user` means everywhere -- see
 * issueToken() in access/orchestration/auth.js. Permissions are not among them: the
 * catalog is editable at runtime (RF-USR-05), so they are read per request instead.
 */
const sessionUserSchema = {
  type: 'object',
  properties: {
    id: { type: 'integer', example: 12 },
    email: { type: 'string', format: 'email', example: 'ana.ruiz@uaq.mx' },
    fullName: { type: 'string', example: 'Ana Ruiz' },
    roleId: { type: 'integer', example: 3 },
    role: {
      type: 'string',
      description:
        'roles.name, not an id: ids differ per database, the name is the stable ' +
        'identifier the frontend and requireRole() compare against.',
      example: 'worker',
    },
    areaId: {
      type: ['integer', 'null'],
      description:
        'users.primary_area_id, so a screen knows which area the signed-in user belongs ' +
        'to without spending a request on it. Like `role`, it is a snapshot: nothing ' +
        're-reads the database on a verified token, so it can be up to seven days behind. ' +
        'Good enough to render with, not to authorise or to record history on -- ' +
        '`logs.area_id` is resolved from the database at write time for that reason.',
      example: 2,
    },
  },
  required: ['id', 'email', 'fullName', 'roleId', 'role', 'areaId'],
};

/**
 * Builds the document. A function rather than a module-level constant so the server URL is
 * read when the API is mounted rather than when this module is first imported -- import
 * order is not something a caller should have to reason about to get the right host.
 */
export function buildOpenApiDocument() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Imagen UAQ API',
      version: '0.1.0',
      description: [
        'API interna de la Dirección de Imagen y Comunicación de la UAQ.',
        '',
        'The USR half of the system is reachable over HTTP -- authentication, sessions,',
        'staff accounts, areas and roles -- plus the first half of MIG: a Microsoft',
        'sign-in and the registry of Excel workbooks it reads (RF-MIG-01). SOL, PRY, FLW,',
        'TSK, EST, CAL, ARC, FIN, INV, IMP, RPT and EXT exist in the requirements and, for',
        'some, in the schema, but have no endpoints yet -- their absence here is the state',
        'of the work, not an omission from this document.',
        '',
        '**Authentication.** `POST /api/auth/login` returns a bearer token good for seven',
        'days. Paste it into *Authorize* to exercise the guarded routes below.',
        '',
        '**Accounts are never self-registered** (RF-USR-01, RF-USR-02). An admin creates',
        'one with `POST /api/users`, which returns a single-use `inviteToken`; its owner',
        'redeems it at `POST /api/auth/activate` to choose a password and get a session.',
      ].join('\n'),
    },
    servers: [
      {
        url: '/',
        description: 'This server',
      },
      ...(process.env.API_DOMAIN
        ? [{ url: process.env.API_DOMAIN, description: 'API_DOMAIN from the environment' }]
        : []),
    ],
    tags: [
      {
        name: 'service',
        description: 'Liveness and readiness. No database, or only the database.',
      },
      { name: 'auth', description: 'Sessions, invitations and the identity behind a token.' },
      { name: 'users', description: 'Staff accounts. Coordination only (RF-USR-02).' },
      {
        name: 'areas',
        description:
          'Areas, who is in them, and how they hang off each other. A coordination is not ' +
          'a different record from an area -- it is an area with areas under it ' +
          '(RF-USR-09). Reads are open to any signed-in user (RF-USR-03); writes are ' +
          "coordination's.",
      },
      {
        name: 'contract-types',
        description:
          'The schemes of employment RF-AUS-02 names, read-only. A form creating an ' +
          'account has to name one, and the ids are per-database. Adding a scheme is a ' +
          'migration; how many days each one grants is `contract_type_entitlements` ' +
          '(RF-AUS-04), not this list.',
      },
      {
        name: 'roles',
        description:
          'The role catalogue and the permissions each role grants. `admin` and `finance` ' +
          'arrive with the two grants that are definitions rather than configuration; ' +
          '`worker` and `area_lead` arrive with none, because theirs is a policy decision ' +
          'coordination makes here (RF-USR-05).',
      },
      {
        name: 'microsoft',
        description:
          'Microsoft accounts connected by staff, whose delegated access reads the Excel ' +
          'workbooks the areas keep during the transition (RF-MIG-01). One feature with ' +
          '`spreadsheets`, sharing `spreadsheet.read` / `spreadsheet.write`. A person may ' +
          'use and revoke the accounts they connected; an admin may use anyone\'s.',
      },
      {
        name: 'spreadsheets',
        description:
          'The registry of workbooks and the table or worksheet inside each (RF-MIG-01, ' +
          'RF-MIG-02). Registering records which book and which account reads it; mapping ' +
          'its columns onto a request format is the next iteration and is absent here.',
      },
      {
        name: 'schemas',
        description:
          'Request formats (RF-SOL-01) and their immutable versions. Reads are open to any ' +
          'signed-in user; writes require `schema.manage`.',
      },
      {
        name: 'forms',
        description:
          'Public forms (RF-SOL-01, RF-MIG-01): a format answered through a link, with no ' +
          'session. Each answer is a request with source `form`, appended to the link workbook.',
      },
      {
        name: 'workflows',
        description:
          'Flow templates (RF-FLW-02, RF-PRY-06): ordered phases whose stages run in ' +
          'parallel, versioned and immutable like request formats. Reads are open to any ' +
          'signed-in user; writes require `workflow.manage`.',
      },
      {
        name: 'requests',
        description:
          'The intake (RF-SOL-03 … RF-SOL-08). A request is not an early project: they are ' +
          'separate rows, `projectId` is the link, and `convert` is the one crossing. Values ' +
          'are coerced against the format\'s fields, so a value typed here and the same value ' +
          'read out of a spreadsheet land identically.',
      },
      {
        name: 'projects',
        description:
          'Projects (RF-PRY-02), their stages (RF-FLW-01), the sign-offs that move them ' +
          '(RF-FLW-03) and the values that cross stages (RF-FLW-06). A project has no ' +
          'current stage: the active stage is the set of stages whose status is `active`, ' +
          'which is what `activeStageIds` reports.',
      },
      {
        name: 'requesters',
        description:
          'The requesting party is a string on the request and the project, not a row ' +
          '(RF-SOL-07). This is the autocomplete over the strings already in use, so a ' +
          'correction at conversion converges on one spelling instead of adding another.',
      },
      {
        name: 'statuses',
        description:
          'The status catalogue, configurable per area (RF-EST-02). `areaId` null is the ' +
          'global catalogue every area starts from. Reads need only a session; writes need ' +
          '`status.manage`.',
      },
      {
        name: 'documents',
        description:
          'The folder tree and its files (RF-ARC-01, RF-ARC-02). Names and folders live in ' +
          'Postgres, bytes in MinIO keyed by SHA-256, so renames and moves never touch the ' +
          'bytes. Reads need `document.read`, writes `document.write`, and deleting or resharing ' +
          'other people’s work `document.manage`, issuing share links `document.share`. Names need not be unique: items are told ' +
          'apart by id. Which folders a person may ' +
          'touch comes from owning the folder or an ancestor, or from the nearest ancestor ' +
          'shared with one of their areas. A folder you cannot read is a 404.',
      },
      {
        name: 'data-types',
        description:
          'The catalogue of field types a format may use. Read-only: a type is a coercion ' +
          'rule the server implements, so adding one is a migration.',
      },
      {
        name: 'tasks',
        description:
          "Each person's stages, the area inbox and the load panel (RF-TSK-01 to RF-TSK-07). The " +
          'unit of work is the project stage; there are no free-standing tasks. Reading your own ' +
          'stages needs `task.read`; handing work out needs `task.write` and leading the ' +
          "stage's area (admin leads every area). Load is a count of open stages, never hours.",
      },
      {
        name: 'calendar',
        description:
          'Stages, absences, global events and semester closure windows over a span of days ' +
          '(RF-CAL-02, RF-CAL-03, RF-CAL-05). Reading needs `calendar.read`: coordination may see ' +
          'every area, anyone else their own areas, themselves and the global events. Stage events ' +
          'are kept by the server and absences never carry the reason. Global events and closure ' +
          'windows are written under `calendar.write`.',
      },
      {
        name: 'notifications',
        description:
          "The caller's notifications (RF-EST-06, RF-FLW-04). Any session may read and mark its own; " +
          'the recipient is always the token\'s user. They are written by the server: stage events ' +
          '(activated, assigned, delivered, signed off) and scheduled jobs (birthdays, files about to ' +
          'expire). Each new one is also pushed live over Socket.IO as `notification:new`.',
      },
      {
        name: 'finance',
        description:
          'Finance records and what each project is missing (RF-FIN-01 to RF-FIN-18; DATAMODEL §2.20): ' +
          'quotes, invoices, oficios, payments both ways, referenced receipts and providers. No record has ' +
          'stages: it is uploaded, and finance asks for a corrected version when it is wrong. Areas upload ' +
          'quotes and invoices with `project.write`; the rest, corrections and completing a project, is ' +
          '`finance.write`. Little is required: finance reads the gaps instead. Amounts travel as ' +
          'strings with two decimals.',
      },
      {
        name: 'absences',
        description:
          'Staff absences and leave (RF-AUS-01 to RF-AUS-15): types, requests, approval, balances ' +
          'and who is away. Availability is public, and the reason and the oficio are not (RF-AUS-13).',
      },
      {
        name: 'print',
        description: 'The print shop (RF-IMP-01 to RF-IMP-08): presses, the pantone catalog and work orders.',
      },
      {
        name: 'vehicles',
        description: 'Vehicles and their bookings for delivering and picking up material (RF-CAL-04).',
      },
      {
        name: 'photos',
        description:
          'The photo service desk (RF-PRY-06; DATAMODEL §2.23): groups with pre-generated folios, the ' +
          'price catalog, cajas payments, proofs and finals in their own bucket, and how long photos ' +
          'live. Reading needs `photo.read`; writing and the sheets, which carry codes, `photo.manage`.',
      },
      {
        name: 'photo portal',
        description:
          "The client's page, without a session: the folio's 8-character code is the credential. " +
          'An address that sends 20 codes that open nothing in an hour gets 429.',
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description:
            'The `token` returned by `POST /api/auth/login` or `POST /api/auth/activate`. ' +
            'HS256, valid seven days -- but the user row is re-read on every request, so ' +
            'a deleted account stops working at once, and role, area and name are always ' +
            'the current ones rather than the ones the token was signed with.',
        },
      },
      schemas: {
        Error: errorSchema,
        SessionUser: sessionUserSchema,
        HealthReport: {
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['ok', 'degraded'] },
            database: {
              type: 'object',
              properties: {
                reachable: { type: 'boolean' },
                latencyMs: {
                  type: 'integer',
                  description: 'Present when reachable.',
                  example: 3,
                },
                error: {
                  type: 'string',
                  description: 'Present when not reachable.',
                  example: 'ECONNREFUSED',
                },
              },
              required: ['reachable'],
            },
            storage: {
              type: 'object',
              description: 'The MinIO bucket file content lives in. Same shape as `database`.',
              properties: {
                reachable: { type: 'boolean' },
                latencyMs: { type: 'integer', example: 4 },
                error: { type: 'string', example: 'Storage is not open. Call openStorage() first.' },
              },
              required: ['reachable'],
            },
            uptime: {
              type: 'number',
              description: 'Seconds since this process started.',
              example: 412.7,
            },
          },
          required: ['status', 'database', 'uptime'],
        },
        CreatedUser: {
          allOf: [
            { $ref: '#/components/schemas/SessionUser' },
            {
              type: 'object',
              properties: {
                primaryAreaId: {
                  type: ['integer', 'null'],
                  description: 'The area the account belongs to, or null (RF-USR-09).',
                  example: 2,
                },
              },
            },
          ],
        },
        LoginRequest: {
          type: 'object',
          properties: {
            email: { type: 'string', format: 'email', example: 'ana.ruiz@uaq.mx' },
            password: { type: 'string', format: 'password', minLength: 8 },
          },
          required: ['email', 'password'],
        },
        SessionResponse: {
          type: 'object',
          properties: {
            token: { type: 'string', description: 'HS256 JWT, valid seven days.' },
            user: { $ref: '#/components/schemas/SessionUser' },
          },
          required: ['token', 'user'],
        },
        ActivateRequest: {
          type: 'object',
          properties: {
            token: {
              type: 'string',
              description:
                'The `inviteToken` from POST /api/users. Valid only while the account has ' +
                'no password, which is what makes it single-use.',
            },
            password: {
              type: 'string',
              format: 'password',
              minLength: 8,
              description: 'Chosen by the account owner. Stored as bcrypt, cost 12.',
            },
          },
          required: ['token', 'password'],
        },
        UpdateProfileRequest: {
          type: 'object',
          description:
            'Every key optional; an absent key keeps its value. Contract type, area and ' +
            'schedule are dropped if sent -- they are conditions of employment coordination ' +
            'sets through PATCH /api/users/{id}.',
          properties: {
            fullName: { type: 'string', maxLength: 200, example: 'Ana Ruiz' },
            email: { type: 'string', format: 'email', maxLength: 320 },
            birthday: { type: ['string', 'null'], format: 'date', example: '1990-05-04' },
          },
        },
        ChangePasswordRequest: {
          type: 'object',
          properties: {
            currentPassword: { type: 'string', format: 'password' },
            newPassword: { type: 'string', format: 'password', minLength: 8 },
          },
          required: ['currentPassword', 'newPassword'],
        },
        CreateUserRequest: {
          type: 'object',
          properties: {
            email: {
              type: 'string',
              format: 'email',
              maxLength: 320,
              description:
                'Lower-cased and trimmed on the way in; uniqueness is on the stored form.',
              example: 'ana.ruiz@uaq.mx',
            },
            fullName: { type: 'string', maxLength: 200, example: 'Ana Ruiz' },
            roleId: {
              type: 'integer',
              description:
                'roles.id. One of the three levels in RF-USR-02; the caller may not choose ' +
                'their own, which is why there is no self-registration.',
              example: 3,
            },
            contractTypeId: {
              type: 'integer',
              description:
                'contract_types.id. Required because RF-AUS-04 reads absence caps from it.',
              example: 1,
            },
            primaryAreaId: {
              type: ['integer', 'null'],
              description:
                'areas.id (RF-USR-09). Optional, but required when isAreaLeader is true.',
              example: 2,
            },
            birthday: { type: ['string', 'null'], format: 'date', example: '1994-06-30' },
            isAreaLeader: {
              type: 'boolean',
              default: false,
              description: 'Marks the account as the lead of primaryAreaId (RF-USR-04).',
            },
          },
          required: ['email', 'fullName', 'roleId', 'contractTypeId'],
        },
        CreateUserResponse: {
          type: 'object',
          properties: {
            user: { $ref: '#/components/schemas/CreatedUser' },
            inviteToken: {
              type: 'string',
              description:
                'The only moment this exists -- it is not stored and cannot be read back. ' +
                'Alongside the user rather than inside it because it is a credential with ' +
                'a life of its own, not a property of the account.',
            },
          },
          required: ['user', 'inviteToken'],
        },
        InviteResponse: {
          type: 'object',
          properties: { inviteToken: { type: 'string' } },
          required: ['inviteToken'],
        },
        UserArea: {
          type: 'object',
          properties: {
            id: { type: 'integer', example: 3 },
            name: { type: 'string', example: 'Diseño Gráfico' },
            isAreaLeader: { type: 'boolean', example: false },
          },
          required: ['id', 'name', 'isAreaLeader'],
        },
        User: {
          type: 'object',
          properties: {
            id: { type: 'integer', example: 12 },
            fullName: { type: 'string', example: 'Ana Gómez' },
            email: { type: 'string', format: 'email' },
            role: { type: ['string', 'null'], example: 'worker' },
            roleId: { type: 'integer', example: 1 },
            primaryAreaId: { type: ['integer', 'null'], example: 3 },
            areas: {
              type: 'array',
              items: { $ref: '#/components/schemas/UserArea' },
            },
          },
          required: ['id', 'fullName', 'email', 'role', 'roleId', 'primaryAreaId'],
        },
        UserAdmin: {
          allOf: [
            { $ref: '#/components/schemas/User' },
            {
              type: 'object',
              properties: {
                contractTypeId: { type: ['integer', 'null'] },
                birthday: { type: ['string', 'null'], format: 'date' },
                createdAt: { type: 'string', format: 'date-time' },
                deletedAt: {
                  type: ['string', 'null'],
                  format: 'date-time',
                  description:
                    'Non-null only when the caller asked for includeDeleted, which is ' +
                    'honoured for an admin and ignored for anybody else.',
                },
              },
            },
          ],
        },
        UserListResponse: {
          type: 'object',
          properties: {
            users: {
              type: 'array',
              items: { $ref: '#/components/schemas/UserAdmin' },
            },
            total: {
              type: 'integer',
              description: 'Matching rows before the page window is applied.',
            },
            limit: { type: 'integer' },
            offset: { type: 'integer' },
          },
          required: ['users', 'total', 'limit', 'offset'],
        },
        UserSearchResult: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            fullName: { type: 'string' },
            email: { type: 'string', format: 'email' },
          },
          required: ['id', 'fullName', 'email'],
        },
        UpdateUserRequest: {
          type: 'object',
          description:
            'Partial: only the keys present are changed, merged against the current row. ' +
            'The role is deliberately absent: it changes through PUT /api/users/{id}/role, ' +
            'under its own permission (RF-USR-02).',
          properties: {
            fullName: { type: 'string', maxLength: 200 },
            email: { type: 'string', format: 'email', maxLength: 320 },
            birthday: { type: ['string', 'null'], format: 'date' },
            contractTypeId: { type: 'integer', minimum: 1 },
            primaryAreaId: { type: ['integer', 'null'], minimum: 1 },
            scheduleId: { type: ['integer', 'null'], minimum: 1 },
          },
        },
        Area: {
          type: 'object',
          properties: {
            id: { type: 'integer', example: 3 },
            name: { type: 'string', example: 'Diseño Gráfico' },
            description: { type: ['string', 'null'], example: null },
            parentAreaId: {
              type: ['integer', 'null'],
              description:
                'Present on the create response only: the parent the area was written ' +
                'under, or null for a root. The chart carries it on every node.',
            },
            isActive: { type: 'boolean', readOnly: true, description: 'False once retired.' },
          },
          required: ['id', 'name', 'description'],
        },
        CreateAreaRequest: {
          type: 'object',
          properties: {
            name: { type: 'string', maxLength: 200, example: 'Coordinación de Imagen' },
            description: { type: ['string', 'null'] },
            leaderUserId: {
              type: ['integer', 'null'],
              description:
                'Optional. Written in the same statement as the area, so a failure cannot ' +
                'leave an area nobody is responsible for.',
            },
            parentAreaId: {
              type: ['integer', 'null'],
              description:
                'Optional. Omitted: the area hangs under the one DEFAULT_AREA names in ' +
                '.env (or is a root when that is unset or matches nothing). An id: that ' +
                'parent. An explicit null: a root. Written in the same statement as the area.',
            },
          },
          required: ['name'],
        },
        UpdateAreaRequest: {
          type: 'object',
          description:
            'Partial: only the keys present are changed, merged against the current row.',
          properties: {
            name: { type: 'string', maxLength: 200 },
            description: { type: ['string', 'null'] },
          },
        },
        AreaMember: {
          type: 'object',
          properties: {
            id: { type: 'integer', example: 12 },
            email: { type: 'string', format: 'email', example: 'ana.ruiz@uaq.mx' },
            fullName: { type: 'string', example: 'Ana Ruiz' },
            role: {
              type: 'string',
              description: 'roles.name, not an id -- see SessionUser.',
              example: 'area_lead',
            },
            isAreaLeader: {
              type: 'boolean',
              description:
                'Leadership lives on area_members, not on areas: somebody can lead one ' +
                'area and be an ordinary member of another.',
            },
          },
          required: ['id', 'email', 'fullName', 'role', 'isAreaLeader'],
        },
        OrgChartNode: {
          type: 'object',
          description:
            'One area and everything under it. Self-referential through `children`, so ' +
            "react-organizational-chart's <Tree>/<TreeNode> recurse over it directly.",
          properties: {
            id: { type: 'integer', example: 3 },
            name: { type: 'string', example: 'Diseño Gráfico' },
            description: { type: ['string', 'null'] },
            parentAreaId: {
              type: ['integer', 'null'],
              description:
                'Null for a root. On the root of a *subtree* request this still carries the ' +
                'parent the area has in the table -- the walk started below it, it is not ' +
                'the top of the organisation.',
            },
            depth: {
              type: 'integer',
              description:
                'Computed by the recursive walk, not stored: depth is a consequence of ' +
                'where the area currently hangs, and a stored copy would go stale on every ' +
                're-parent. Relative to the root of this response.',
              example: 1,
            },
            leaders: {
              type: 'array',
              description:
                'A projection of `members`, not a separate set -- whoever heads the area, ' +
                'for the node label.',
              items: { $ref: '#/components/schemas/AreaMember' },
            },
            members: {
              type: 'array',
              items: { $ref: '#/components/schemas/AreaMember' },
            },
            memberCount: { type: 'integer', example: 7 },
            children: {
              type: 'array',
              items: { $ref: '#/components/schemas/OrgChartNode' },
            },
          },
          required: [
            'id',
            'name',
            'description',
            'parentAreaId',
            'depth',
            'leaders',
            'members',
            'memberCount',
            'children',
          ],
        },
        OrgChart: {
          type: 'object',
          properties: {
            roots: {
              type: 'array',
              description:
                'Every area with no parent. A forest and not a single tree: the ' +
                'organisation has several independent heads, and inventing a synthetic root ' +
                'to join them would put a box in the chart that answers to nobody.',
              items: { $ref: '#/components/schemas/OrgChartNode' },
            },
          },
          required: ['roots'],
        },
        AreaParent: {
          type: 'object',
          properties: {
            areaId: { type: 'integer' },
            parentAreaId: { type: ['integer', 'null'] },
            changed: {
              type: 'boolean',
              description:
                'DELETE only. False when the area was already a root -- still a 200, ' +
                'because the caller asked for it to have no parent and it has none.',
            },
          },
          required: ['areaId', 'parentAreaId'],
        },
        AreaMembership: {
          type: 'object',
          properties: {
            userId: { type: 'integer' },
            areaId: { type: 'integer' },
            isAreaLeader: { type: 'boolean' },
          },
          required: ['userId', 'areaId', 'isAreaLeader'],
        },
        ContractType: {
          type: 'object',
          description:
            'A scheme of employment (RF-AUS-02). The id differs per database -- it comes ' +
            'from a sequence, not from the requirement -- so a client picks by name and ' +
            'sends the id back, never the other way round.',
          properties: {
            id: { type: 'integer', example: 11 },
            name: { type: 'string', maxLength: 200, example: 'Becario' },
          },
          required: ['id', 'name'],
        },
        Role: {
          type: 'object',
          properties: {
            id: { type: 'integer', example: 3 },
            name: {
              type: 'string',
              maxLength: 50,
              description:
                'The stable identifier requireRole() compares. A rename takes effect on ' +
                'the holder\'s next request, because verifyToken() reads `role` from the ' +
                'user row rather than from the token.',
              example: 'area_lead',
            },
            description: { type: ['string', 'null'] },
          },
          required: ['id', 'name', 'description'],
        },
        ContractTypeRequest: {
          type: 'object',
          properties: { name: { type: 'string', maxLength: 200 } },
          required: ['name'],
        },
        RoleRequest: {
          type: 'object',
          properties: {
            name: { type: 'string', maxLength: 50 },
            description: { type: ['string', 'null'] },
          },
          required: ['name'],
        },
        Permission: {
          type: 'object',
          properties: {
            id: { type: 'integer', example: 11 },
            code: {
              type: 'string',
              maxLength: 100,
              pattern: '^[a-z0-9]+(\\.[a-z0-9]+)+$',
              description:
                'Dotted resource.action. `project.read` and `project.write` are two rows ' +
                'and not two levels of one, which is what makes RF-USR-05 expressible.',
              example: 'area.manage',
            },
            label: { type: 'string', maxLength: 200, example: 'Administrar áreas' },
            description: { type: ['string', 'null'] },
          },
          required: ['id', 'code', 'label', 'description'],
        },
        PermissionRequest: {
          type: 'object',
          properties: {
            code: { type: 'string', maxLength: 100, example: 'invoice.write' },
            label: { type: 'string', maxLength: 200, example: 'Editar facturas' },
            description: { type: ['string', 'null'] },
          },
          required: ['code', 'label'],
        },
        SetRolePermissionsRequest: {
          type: 'object',
          properties: {
            permissions: {
              type: 'array',
              description:
                'Permission **codes**, not ids: ids come from a sequence and differ per ' +
                'database, so the same request would grant different things on staging and ' +
                'in production. An empty array revokes everything.',
              items: { type: 'string' },
              example: ['project.read', 'project.write', 'area.manage'],
            },
          },
          required: ['permissions'],
        },
        RolePermissionGrant: {
          type: 'object',
          properties: {
            roleId: { type: 'integer' },
            permissionId: { type: 'integer' },
            granted: {
              type: 'boolean',
              description:
                'False when the role already held it. Still a success -- the caller asked ' +
                'for the grant to exist and it does; the status code is 200 rather than 201.',
            },
          },
          required: ['roleId', 'permissionId', 'granted'],
        },
        RolePermissionRevoke: {
          type: 'object',
          properties: {
            roleId: { type: 'integer' },
            permissionId: { type: 'integer' },
            revoked: { type: 'boolean' },
          },
          required: ['roleId', 'permissionId', 'revoked'],
        },
        MicrosoftAccount: {
          type: 'object',
          description:
            'A delegated grant. Never carries the refresh token, sealed or otherwise: that ' +
            'column exists to be sent to Microsoft, not to a client.',
          properties: {
            id: { type: 'integer', example: 4 },
            userId: { type: 'integer', description: 'Who connected it.', example: 12 },
            userFullName: { type: ['string', 'null'], example: 'Ana Ruiz' },
            email: { type: ['string', 'null'], example: 'ana.ruiz@uaq.mx' },
            displayName: { type: ['string', 'null'], example: 'Ana Ruiz' },
            tenantId: {
              type: 'string',
              description: 'The `tid` claim: an organisation, or the personal-accounts tenant.',
            },
            scopes: { type: 'string', example: 'Files.Read.All User.Read' },
            connectedAt: { type: 'string', format: 'date-time' },
            lastUsedAt: { type: ['string', 'null'], format: 'date-time' },
            revokedAt: { type: ['string', 'null'], format: 'date-time' },
          },
          required: ['id', 'userId', 'email', 'displayName', 'tenantId', 'scopes', 'connectedAt', 'lastUsedAt', 'revokedAt'],
        },
        MicrosoftApp: {
          type: 'object',
          description:
            'The Azure app registration in force. The secret is never returned -- only ' +
            'whether one is set -- and `source` says whether it came from the microsoft_app ' +
            'row or from MS_* in .env.',
          properties: {
            source: { type: ['string', 'null'], enum: ['database', 'env', null] },
            tenantId: { type: ['string', 'null'], example: 'common' },
            clientId: { type: ['string', 'null'], example: '3f2a...-....' },
            hasSecret: { type: 'boolean' },
            redirectUri: {
              type: 'string',
              format: 'uri',
              description: 'What the registration must list as its Web redirect URI. Derived from API_DOMAIN.',
            },
            updatedAt: { type: ['string', 'null'], format: 'date-time' },
            updatedByName: { type: ['string', 'null'] },
          },
          required: ['source', 'tenantId', 'clientId', 'hasSecret', 'redirectUri', 'updatedAt', 'updatedByName'],
        },
        SetMicrosoftAppRequest: {
          type: 'object',
          properties: {
            tenantId: { type: 'string', maxLength: 64, default: 'common', description: '`common`, `organizations`, or a tenant id.' },
            clientId: { type: 'string', maxLength: 64, description: 'Application (client) ID from the Entra portal.' },
            clientSecret: {
              type: 'string',
              description: 'Required the first time; omit afterwards to keep the stored one.',
            },
          },
          required: ['clientId'],
        },
        MicrosoftConnectUrl: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              format: 'uri',
              description:
                'Send the browser here. Microsoft redirects it to GET /api/microsoft/callback, ' +
                'which finishes the connection and redirects to FRONTEND_DOMAIN with ' +
                '?microsoft=connected or ?microsoft=error&reason=...',
            },
          },
          required: ['url'],
        },
        WorkbookEntry: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Graph\'s id for the table or worksheet.' },
            name: { type: 'string', example: 'Tabla1' },
          },
          required: ['id', 'name'],
        },
        ResolvedWorkbook: {
          type: 'object',
          description:
            'What a pasted link points at, seen with the given account. The ids are what ' +
            'POST /api/spreadsheets takes; `tables` and `worksheets` are what the person ' +
            'picks the table from.',
          properties: {
            driveId: { type: 'string', example: 'b!x7Qw...' },
            itemId: { type: 'string', example: '01BYE5RZ...' },
            name: { type: 'string', example: 'Seguimiento 2026.xlsx' },
            webUrl: { type: ['string', 'null'], format: 'uri' },
            tables: { type: 'array', items: { $ref: '#/components/schemas/WorkbookEntry' } },
            worksheets: { type: 'array', items: { $ref: '#/components/schemas/WorkbookEntry' } },
          },
          required: ['driveId', 'itemId', 'name', 'webUrl', 'tables', 'worksheets'],
        },
        Sheet: {
          type: 'object',
          properties: {
            id: { type: 'integer', example: 7 },
            name: { type: 'string', example: 'Seguimiento de solicitudes 2026' },
            driveId: { type: 'string' },
            itemId: { type: 'string' },
            tableName: {
              type: ['string', 'null'],
              description: 'Table or worksheet inside the book. Null means the first one.',
            },
            webUrl: { type: ['string', 'null'], format: 'uri' },
            schemaVersionId: {
              type: ['integer', 'null'],
              description: 'The format it maps onto. Null until it is mapped.',
            },
            columnMap: { type: 'object', description: 'Excel header -> field key. Empty until mapped.' },
            mapped: { type: 'boolean', description: 'schemaVersionId is not null.' },
            syncIntervalMinutes: {
              type: ['integer', 'null'],
              minimum: 15,
              description: 'Minutes between automatic imports. Null means manual only.',
            },
            lastImportedAt: { type: ['string', 'null'], format: 'date-time' },
            markedRows: {
              type: 'integer',
              readOnly: true,
              description:
                'Rows marked as already seen without being imported (see POST /baseline).',
            },
            accountId: { type: 'integer', description: 'The microsoft account that reads it.' },
            accountEmail: { type: ['string', 'null'] },
            accountDisplayName: { type: ['string', 'null'] },
            accountRevoked: {
              type: 'boolean',
              description: 'The account behind it has been revoked; reads will 404 until it is reconnected.',
            },
            registeredBy: { type: ['integer', 'null'] },
            registeredByName: { type: ['string', 'null'] },
            createdAt: { type: 'string', format: 'date-time' },
          },
          required: ['id', 'name', 'driveId', 'itemId', 'tableName', 'schemaVersionId', 'mapped', 'accountId', 'accountRevoked', 'createdAt'],
        },
        RegisterSheetRequest: {
          type: 'object',
          description: 'The ids come from GET /api/spreadsheets/resolve; nothing here is checked against Microsoft.',
          properties: {
            accountId: { type: 'integer', description: 'An account the caller may use.' },
            name: { type: 'string', maxLength: 300 },
            driveId: { type: 'string', maxLength: 255 },
            itemId: { type: 'string', maxLength: 255 },
            tableName: { type: ['string', 'null'], maxLength: 200, description: 'Omit or null for the first table.' },
            webUrl: { type: ['string', 'null'], format: 'uri', description: 'Kept for the UI to link back to; not the key.' },
          },
          required: ['accountId', 'name', 'driveId', 'itemId'],
        },
        SheetPreview: {
          type: 'object',
          properties: {
            sheet: { $ref: '#/components/schemas/Sheet' },
            kind: { type: 'string', enum: ['table', 'worksheet'] },
            name: { type: 'string', description: 'The table or worksheet actually read.' },
            headers: {
              type: 'array',
              items: {},
              description: 'The header row as Excel holds it: strings, numbers, empty strings for blanks.',
            },
            rows: {
              type: 'array',
              items: { type: 'array', items: {} },
              description:
                'Up to five rows under the header, same cell semantics, so a person can ' +
                'recognise the tracker by its data and not only by its column names.',
            },
          },
          required: ['sheet', 'kind', 'name', 'headers', 'rows'],
        },
        RequestListItem: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            folio: { type: 'string', example: 'SOL-000004', description: 'From a sequence (RF-SOL-03).' },
            title: { type: 'string' },
            requester: { type: ['string', 'null'], example: 'Facultad de Química' },
            areaId: {
              type: ['integer', 'null'],
              description: 'The inbox it was routed to by hand (RF-SOL-02). A request routed by its flow may have none.',
            },
            areaName: { type: ['string', 'null'] },
            hasFlow: { type: 'boolean', description: 'Whether it is routed by a flow (DATAMODEL 2.5).' },
            firstPhaseAreas: {
              type: 'array',
              items: { type: 'string' },
              description: 'The areas of its flow\'s first phase: the inboxes it sits in.',
            },
            statusId: { type: 'integer' },
            statusCode: { type: 'string', example: 'recibido' },
            statusLabel: { type: 'string' },
            statusSince: { type: 'string', format: 'date-time' },
            assigneeId: { type: ['integer', 'null'] },
            assigneeName: { type: ['string', 'null'] },
            priority: { type: 'integer', description: 'Higher is more urgent (RF-FLW-08).' },
            source: { type: 'string', enum: ['manual', 'form', 'email', 'sheet'] },
            sheetId: { type: ['integer', 'null'] },
            schemaCode: { type: 'string', example: 'papel_institucional' },
            schemaName: { type: 'string' },
            possibleDuplicateOf: {
              type: ['integer', 'null'],
              description: 'Set by the import when a row looks like a correction of an earlier one.',
            },
            projectId: { type: ['integer', 'null'], description: 'Null: not converted yet.' },
            projectKey: { type: ['string', 'null'] },
            createdAt: { type: 'string', format: 'date-time' },
          },
          required: ['id', 'folio', 'title', 'statusId', 'priority', 'source'],
        },
        Request: {
          allOf: [
            { $ref: '#/components/schemas/RequestListItem' },
            {
              type: 'object',
              properties: {
                data: {
                  type: 'object',
                  description:
                    'The whole capture (RF-SOL-06), keyed by field code and coerced by type. ' +
                    'Keys the format no longer has are kept as captured.',
                },
                flow: {
                  oneOf: [{ $ref: '#/components/schemas/RequestFlow' }, { type: 'null' }],
                  description: 'The flow it is routed by, owned by the request until it converts.',
                },
                schemaVersionId: { type: 'integer' },
                schemaId: { type: 'integer' },
                schemaVersion: { type: 'integer' },
                fields: { $ref: '#/components/schemas/SchemaFields' },
                statusIsTerminal: { type: 'boolean' },
                sheetName: { type: ['string', 'null'] },
                sourceIndex: { type: ['integer', 'null'], description: 'The row it came from; decorative.' },
                sourceData: {
                  type: ['object', 'null'],
                  description: 'The raw spreadsheet row by header, unmapped columns included.',
                },
                sourceHash: { type: ['string', 'null'] },
                duplicateOfFolio: { type: ['string', 'null'] },
                projectTitle: { type: ['string', 'null'] },
                folderId: { type: ['integer', 'null'] },
                createdBy: { type: ['integer', 'null'] },
                createdByName: { type: ['string', 'null'] },
                deletedAt: { type: ['string', 'null'], format: 'date-time' },
                warnings: {
                  type: 'array',
                  readOnly: true,
                  description:
                    'Only on a write, and only when there were any: a kept unknown key, or a ' +
                    'value that could not be read.',
                  items: {
                    type: 'object',
                    properties: { key: { type: 'string' }, message: { type: 'string' } },
                  },
                },
              },
            },
          ],
        },
        CreateRequestRequest: {
          type: 'object',
          description: 'Send `schemaId` for the format\'s latest version, or `schemaVersionId` for one exactly.',
          properties: {
            schemaId: { type: 'integer' },
            schemaVersionId: { type: 'integer' },
            title: { type: 'string', maxLength: 300 },
            requester: { type: 'string', maxLength: 300, example: 'Facultad de Química' },
            data: {
              type: 'object',
              description:
                'Keyed by field code. Values are coerced by the field\'s type: `1,250` becomes ' +
                '1250, `15/03/2026` becomes 2026-03-15, `sí` becomes true. A required field ' +
                'missing, or a value that cannot be read, is a 400 naming every complaint.',
              example: { descripcion: 'Carteles para el congreso', tiraje: '1,000', fecha_entrega: '15/03/2026' },
            },
            areaId: { type: 'integer', description: 'The inbox it lands in (RF-SOL-02).' },
            assigneeId: { type: 'integer' },
            statusId: { type: 'integer', description: 'Omitted: the global `recibido`.' },
            priority: { type: 'integer', default: 0 },
            source: {
              type: 'string',
              enum: ['manual', 'form', 'email'],
              default: 'manual',
              description: '`sheet` is refused here: those rows are created by the import.',
            },
          },
          required: ['title'],
        },
        UpdateRequestRequest: {
          type: 'object',
          description:
            'At least one key. Refused once the request belongs to a project, except ' +
            '`requester` and `possibleDuplicateOf`, which stay editable so a name can be ' +
            'corrected and a false duplicate cleared (send `possibleDuplicateOf: null`).',
          properties: {
            title: { type: 'string', maxLength: 300 },
            requester: { type: 'string', maxLength: 300 },
            data: { type: 'object', description: 'Replaces the capture whole, re-coerced.' },
            areaId: { type: 'integer' },
            assigneeId: { type: 'integer' },
            priority: { type: 'integer' },
            possibleDuplicateOf: { type: ['integer', 'null'] },
          },
        },
        ConvertRequestRequest: {
          type: 'object',
          description:
            'Anything omitted is taken from the request. Every captured value becomes a ' +
            'project field value keyed by its field code.',
          properties: {
            key: { type: 'string', maxLength: 50, description: 'Omitted: `PRY-000001` from the sequence.' },
            title: { type: 'string', maxLength: 300 },
            requester: {
              type: 'string',
              maxLength: 300,
              description: 'The correction moment: this is where the /api/requesters autocomplete lands.',
            },
            description: { type: 'string' },
            statusId: { type: 'integer' },
            priority: { type: 'integer' },
            hasCost: { type: 'boolean', default: false },
            carriedOver: { type: 'boolean', default: false },
            startsOn: { type: 'string', format: 'date' },
            dueOn: { type: 'string', format: 'date' },
            stages: {
              type: 'array',
              description: 'The first stages, as on POST /api/projects.',
              items: {
                type: 'object',
                properties: {
                  areaId: { type: 'integer' },
                  title: { type: 'string' },
                  seq: { type: 'integer' },
                  assignedTo: { type: 'integer' },
                },
                required: ['areaId', 'title'],
              },
            },
            requestIds: {
              type: 'array',
              items: { type: 'integer' },
              description: 'More requests to answer with the same project (RF-PRY-01).',
            },
          },
        },
        RequestFlow: {
          type: 'object',
          properties: {
            workflowVersionId: {
              type: ['integer', 'null'],
              description: 'The template version it was copied from; null when designed for this request.',
            },
            workflowId: { type: ['integer', 'null'] },
            workflowName: { type: ['string', 'null'] },
            version: { type: ['integer', 'null'] },
            phases: { type: 'array', items: { $ref: '#/components/schemas/FlowPhase' } },
          },
          required: ['phases'],
        },
        SetRequestFlowRequest: {
          type: 'object',
          description:
            'Exactly one of the two. The request\'s previous flow, if any, is replaced whole.',
          properties: {
            workflowId: {
              type: 'integer',
              description: 'Copy this template\'s latest version.',
            },
            phases: {
              type: 'array',
              minItems: 1,
              maxItems: 30,
              description: 'A flow designed for this request, in the template shape.',
              items: { $ref: '#/components/schemas/FlowPhaseInput' },
            },
          },
        },
        ConvertResponse: {
          type: 'object',
          properties: {
            project: { $ref: '#/components/schemas/Project' },
            discardedFlows: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Folios of the other requests whose flows were dropped: the project takes the ' +
                'flow of the first request that has one.',
            },
            conflicts: {
              type: 'array',
              description:
                'Keys two requests both captured: the first wins and the rest are reported ' +
                'here rather than silently dropped.',
              items: {
                type: 'object',
                properties: {
                  key: { type: 'string' },
                  folio: { type: 'string', description: 'The request whose value was discarded.' },
                  kept: { type: 'string' },
                  discarded: { type: 'string' },
                },
              },
            },
          },
          required: ['project', 'conflicts'],
        },
        ProjectStage: {
          type: 'object',
          properties: {
            id: { type: 'integer', description: 'This attempt (`project_stages.id`).', example: 9 },
            projectId: { type: 'integer', example: 4 },
            flowStageId: {
              type: 'integer',
              description:
                'The definition every attempt of this stage shares (`flow_stages.id`). A rerun ' +
                'keeps it.',
              example: 5,
            },
            phaseId: { type: 'integer', example: 2 },
            phaseName: { type: 'string', example: 'Fase 1' },
            seq: {
              type: 'integer',
              description:
                'The phase. Stages in one phase run in parallel; approving the last open one ' +
                'starts the next phase.',
              example: 1,
            },
            position: { type: 'integer', description: 'Display order within the phase.', example: 1 },
            areaId: { type: 'integer', example: 3 },
            areaName: { type: ['string', 'null'], example: 'Diseño Gráfico' },
            title: { type: 'string', example: 'Diseño de la propuesta' },
            attempt: {
              type: 'integer',
              description: 'Rises when a rejected sign-off sends the work back (RF-FLW-03).',
              example: 1,
            },
            status: {
              type: 'string',
              enum: ['pending', 'active', 'waiting_external', 'done', 'cancelled'],
              description:
                'The flow machine, not the visible catalogue. `done` is reached only by ' +
                'recording an approval.',
            },
            blockedReason: {
              type: ['string', 'null'],
              description: 'Required while `waiting_external` (RF-FLW-07).',
            },
            assignedTo: { type: ['integer', 'null'] },
            assignedToName: { type: ['string', 'null'] },
            eventId: { type: ['integer', 'null'], description: 'The calendar entry, RF-CAL-02.' },
            startedAt: { type: ['string', 'null'], format: 'date-time' },
            endedAt: { type: ['string', 'null'], format: 'date-time' },
            createdAt: { type: 'string', format: 'date-time' },
            canDeliver: {
              type: 'boolean',
              readOnly: true,
              description: 'Only in GET /api/projects/{id}: whether the caller may deliver it.',
            },
            canSign: {
              type: 'boolean',
              readOnly: true,
              description: "Only in GET /api/projects/{id}: whether the caller may sign it off, leading its area or one above.",
            },
            deliveryNote: { type: ['string', 'null'], description: 'RF-FLW-03: the evidence of what this attempt delivered.' },
            deliveryFileId: { type: ['integer', 'null'], description: 'files.id of the optional file delivered.' },
            deliveryFileName: { type: ['string', 'null'], description: 'Only in GET /api/projects/{id}.' },
            deliveredBy: { type: ['integer', 'null'] },
            deliveredAt: { type: ['string', 'null'], format: 'date-time' },
            inputs: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Field keys this stage needs to do the work (RF-FLW-06). Informational: a value ' +
                'that never arrived is why a stage waits, not a capture error.',
              example: ['dependencia', 'tiraje'],
            },
            outputs: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Field keys this stage owes. **Enforced**: an approval is refused while one of ' +
                'them has no value, which is what makes the next stage find it.',
              example: ['numero_orden'],
            },
            inputNote: { type: ['string', 'null'], description: 'Free text on what comes in.' },
            outputNote: { type: ['string', 'null'], description: 'Free text on what goes out.' },
            estimatedDays: { type: ['integer', 'null'], description: 'Working days expected.' },
            approvals: {
              type: 'array',
              readOnly: true,
              description: 'Only inside a single project read.',
              items: { $ref: '#/components/schemas/Approval' },
            },
          },
          required: ['id', 'projectId', 'flowStageId', 'areaId', 'title', 'seq', 'attempt', 'status'],
        },
        Approval: {
          type: 'object',
          properties: {
            id: { type: 'integer', example: 2 },
            projectStageId: { type: 'integer', example: 9 },
            decision: { type: 'string', enum: ['approved', 'rejected'] },
            approverUserId: { type: 'integer', description: 'Always internal (DATAMODEL 2.11).' },
            approverName: { type: ['string', 'null'] },
            comment: { type: ['string', 'null'], example: 'Conformidad por correo del 3 de marzo' },
            evidenceFileId: {
              type: ['integer', 'null'],
              description:
                "The requester's conformity as evidence rather than a signature. Empty until " +
                'ARC can accept an upload.',
            },
            decidedAt: { type: 'string', format: 'date-time' },
          },
          required: ['id', 'projectStageId', 'decision', 'approverUserId', 'decidedAt'],
        },
        ProjectFieldValue: {
          type: 'object',
          description:
            'A value one stage produced and another reads (RF-FLW-06): the order number, the ' +
            'SIN folio, the pantone. One row per key per project, stored as text.',
          properties: {
            key: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,99}$', example: 'numero_orden' },
            value: { type: 'string', example: 'A-77' },
            producedByStageId: {
              type: ['integer', 'null'],
              description: 'Which stage produced it (RF-PRY-03). Null: it came from the request.',
            },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
          required: ['key', 'value'],
        },
        ProjectListItem: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            key: { type: 'string', example: 'PRY-000012' },
            title: { type: 'string' },
            requester: { type: ['string', 'null'], example: 'Facultad de Química' },
            statusId: { type: 'integer' },
            statusCode: { type: 'string', example: 'en_proceso' },
            statusLabel: { type: 'string', example: 'En proceso' },
            statusSince: { type: 'string', format: 'date-time' },
            priority: { type: 'integer', description: 'Higher is more urgent (RF-FLW-08).' },
            hasCost: { type: 'boolean', description: 'RF-PRY-07.' },
            expectedInvoiceCount: { type: ['integer', 'null'], description: 'RF-FIN-07: declared by finance.' },
            noFinance: { type: 'boolean', description: 'Never goes through finance: left out of every finance list and check.' },
            inClosure: { type: 'boolean', description: 'RF-CAL-03: costed and inside a closure window. A mark, not a block.' },
            carriedOver: { type: 'boolean', description: 'RF-PRY-08.' },
            startsOn: { type: ['string', 'null'], format: 'date' },
            dueOn: { type: ['string', 'null'], format: 'date' },
            closedAt: { type: ['string', 'null'], format: 'date-time' },
            archivedAt: { type: ['string', 'null'], format: 'date-time' },
            createdAt: { type: 'string', format: 'date-time' },
            openStageCount: { type: 'integer', description: 'Stages that are active or waiting.' },
            requestCount: { type: 'integer' },
          },
          required: ['id', 'key', 'title', 'statusId', 'priority'],
        },
        Project: {
          allOf: [
            { $ref: '#/components/schemas/ProjectListItem' },
            {
              type: 'object',
              properties: {
                description: { type: ['string', 'null'] },
                schemaVersionId: { type: ['integer', 'null'] },
                workflowVersionId: {
                  type: ['integer', 'null'],
                  description: 'The template version its flow came from; null when built by hand.',
                },
                statusIsTerminal: { type: 'boolean' },
                editable: {
                  type: 'boolean',
                  readOnly: true,
                  description: 'The caller holds project.write and takes part in the project (RF-USR-06).',
                },
                folderId: { type: ['integer', 'null'] },
                eventCollectionId: { type: ['integer', 'null'] },
                createdBy: { type: ['integer', 'null'] },
                createdByName: { type: ['string', 'null'] },
                deletedAt: { type: ['string', 'null'], format: 'date-time' },
                stages: { type: 'array', items: { $ref: '#/components/schemas/ProjectStage' } },
                fieldValues: { type: 'array', items: { $ref: '#/components/schemas/ProjectFieldValue' } },
                requests: {
                  type: 'array',
                  description: 'The requests this project answers (RF-PRY-01).',
                  items: {
                    type: 'object',
                    properties: {
                      id: { type: 'integer' },
                      folio: { type: 'string', example: 'SOL-000004' },
                      title: { type: 'string' },
                    },
                  },
                },
                activeStageIds: {
                  type: 'array',
                  items: { type: 'integer' },
                  description:
                    'The current stage, as a set: a project may be worked by more than one ' +
                    'area at a time (RF-FLW-09).',
                },
              },
            },
          ],
        },
        CreateProjectRequest: {
          type: 'object',
          properties: {
            title: { type: 'string', maxLength: 300 },
            key: {
              type: 'string',
              maxLength: 50,
              description:
                'Omitted: generated as `PRY-000001`. Sent: uppercased, and must hold only ' +
                'A-Z, 0-9, - and _. Doubles as the folder name.',
              example: 'PAPEL-FCQ-03',
            },
            description: { type: 'string' },
            requester: { type: 'string', maxLength: 300, example: 'Facultad de Química' },
            schemaVersionId: { type: 'integer' },
            statusId: { type: 'integer', description: 'Omitted: the global `recibido`.' },
            priority: { type: 'integer', default: 0 },
            hasCost: { type: 'boolean', default: false },
            carriedOver: { type: 'boolean', default: false },
            startsOn: { type: 'string', format: 'date' },
            dueOn: { type: 'string', format: 'date' },
            fieldValues: {
              type: 'array',
              description: 'Values to seed; empty ones are dropped rather than stored as "".',
              items: {
                type: 'object',
                properties: { key: { type: 'string' }, value: {} },
                required: ['key', 'value'],
              },
            },
            stages: {
              type: 'array',
              description: 'The lowest `seq` starts `active`, the rest `pending`.',
              items: {
                type: 'object',
                properties: {
                  areaId: { type: 'integer' },
                  title: { type: 'string', maxLength: 300 },
                  seq: { type: 'integer' },
                  assignedTo: { type: 'integer' },
                },
                required: ['areaId', 'title'],
              },
            },
            requestIds: {
              type: 'array',
              items: { type: 'integer' },
              description: 'Requests to convert (RF-PRY-01). Linked in the same statement.',
            },
          },
          required: ['title'],
        },
        UpdateProjectRequest: {
          type: 'object',
          description: 'At least one key. Status, closing and archiving have their own routes.',
          properties: {
            key: { type: 'string', maxLength: 50 },
            title: { type: 'string', maxLength: 300 },
            description: { type: 'string' },
            requester: { type: 'string', maxLength: 300 },
            priority: { type: 'integer' },
            hasCost: { type: 'boolean' },
            noFinance: {
              type: 'boolean',
              description:
                'Marks work that never goes through finance (an event set-up, say): it leaves every finance ' +
                'list, the digest and the closing check. Refused with 400 on a costed project, and with 409 ' +
                'while it has quotes, invoices or a declared invoice count.',
            },
            carriedOver: { type: 'boolean' },
            startsOn: { type: 'string', format: 'date' },
            dueOn: { type: 'string', format: 'date' },
          },
        },
        CreateStageRequest: {
          type: 'object',
          description:
            'Adds a stage at the end of phase `seq`, creating the phase as `Fase <seq>` when ' +
            'the project has none there. The same area twice in one phase is two stages.',
          properties: {
            areaId: { type: 'integer' },
            title: { type: 'string', maxLength: 300 },
            seq: { type: 'integer', minimum: 1, default: 1, description: 'The phase.' },
            inputNote: { type: 'string', maxLength: 2000 },
            outputNote: { type: 'string', maxLength: 2000 },
            estimatedDays: { type: 'integer', minimum: 1, maximum: 365 },
            status: { type: 'string', enum: ['pending', 'active'], default: 'pending' },
            assignedTo: { type: 'integer' },
            inputs: {
              type: 'array',
              items: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,99}$' },
              description: 'Field keys the stage needs. Informational.',
            },
            outputs: {
              type: 'array',
              items: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,99}$' },
              description: 'Field keys the stage owes; its sign-off is refused without them.',
            },
          },
          required: ['areaId', 'title'],
        },
        UpdateStageRequest: {
          type: 'object',
          description:
            'At least one key. `done` is refused here: a stage is completed by recording an ' +
            'approval on it. `title`, `inputs`, `outputs`, the notes and `estimatedDays` edit ' +
            'the definition, which every attempt of the stage shares; the rest edits this ' +
            'attempt. A note or the days are cleared by sending null.',
          properties: {
            title: { type: 'string', maxLength: 300 },
            status: { type: 'string', enum: ['pending', 'active', 'waiting_external', 'cancelled'] },
            blockedReason: { type: 'string', description: 'Required when moving to `waiting_external`.' },
            assignedTo: { type: 'integer' },
            inputs: { type: 'array', items: { type: 'string' }, description: 'Replaces the list whole.' },
            outputs: { type: 'array', items: { type: 'string' }, description: 'Replaces the list whole.' },
            inputNote: { type: ['string', 'null'], maxLength: 2000 },
            outputNote: { type: ['string', 'null'], maxLength: 2000 },
            estimatedDays: { type: ['integer', 'null'], minimum: 1, maximum: 365 },
          },
        },
        ApprovalRequest: {
          type: 'object',
          description: 'The approver is the session; `rejected` reruns the stage at attempt + 1.',
          properties: {
            decision: { type: 'string', enum: ['approved', 'rejected'] },
            comment: { type: 'string' },
            evidenceFileId: { type: 'integer' },
          },
          required: ['decision'],
        },
        ApprovalResponse: {
          type: 'object',
          properties: {
            approval: { $ref: '#/components/schemas/Approval' },
            stage: { $ref: '#/components/schemas/ProjectStage' },
            reopened: {
              type: 'array',
              description: 'The fresh attempt a rejection opened; empty on an approval.',
              items: { $ref: '#/components/schemas/ProjectStage' },
            },
            opened: {
              type: 'array',
              description:
                'The next phase\'s stages, when this approval closed the last open stage of its ' +
                'phase (RF-FLW-04). Empty otherwise, and always on a rejection.',
              items: { $ref: '#/components/schemas/ProjectStage' },
            },
          },
          required: ['approval', 'stage', 'reopened', 'opened'],
        },
        FinanceRequestRequest: {
          type: 'object',
          description:
            'Finance marks that the project needs a quote or an invoice. It writes one of two ' +
            'reserved field values (`requiere_cotizacion`, `requiere_factura`), so the board ' +
            'filter and every later reader see it with no special case.',
          properties: {
            kind: { type: 'string', enum: ['quote', 'invoice'] },
            count: {
              type: ['integer', 'null'],
              minimum: 0,
              description: 'For an invoice: how many the project should have (RF-FIN-07). null clears it.',
            },
            needed: {
              type: 'boolean',
              default: true,
              description:
                'false withdraws the request by removing the value: a stored "no" is ' +
                'indistinguishable from a project nobody ever asked about.',
            },
            note: {
              type: 'string',
              description: 'What finance wants the project to know. Omitted, the value is `sí`.',
              example: 'Falta el desglose por partida',
            },
          },
          required: ['kind'],
        },
        FinanceRequestResponse: {
          type: 'object',
          properties: {
            key: { type: 'string', example: 'requiere_factura' },
            needed: { type: 'boolean' },
            note: { type: ['string', 'null'] },
          },
          required: ['key', 'needed'],
        },
        SetFieldValueRequest: {
          type: 'object',
          properties: {
            value: { description: 'Stringified before storage; null or empty is refused.' },
            producedByStageId: { type: 'integer', description: 'Must be a stage of this project.' },
          },
          required: ['value'],
        },
        ColumnRule: {
          type: 'object',
          description:
            'How one target is fed. Columns are named by their header text, so the map survives ' +
            'a reordered sheet and refuses a renamed column by name.',
          properties: {
            op: { type: 'string', enum: ['column', 'constant', 'concat', 'split'] },
            column: { type: 'string', description: 'For `column` and `split`.', example: 'ESTATUS' },
            columns: { type: 'array', items: { type: 'string' }, description: 'For `concat`.' },
            value: { description: 'For `constant`.' },
            separator: { type: 'string', description: 'For `concat` (the joiner) and `split`.' },
            index: { type: 'integer', minimum: 0, description: 'For `split`: which piece.' },
            from: {
              type: 'string',
              enum: ['value', 'text'],
              default: 'value',
              description:
                'A real date arrives as an Excel serial in `value` and as what Excel shows in ' +
                '`text`. Tables carry no text, so `text` falls back to the value there.',
            },
            default: { description: 'Used when the cell is empty.' },
            format: {
              type: 'string',
              enum: ['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'],
              description: 'For a date field whose column holds a written date.',
            },
            truthy: { type: 'array', items: { type: 'string' }, description: 'For a boolean field.' },
            falsy: { type: 'array', items: { type: 'string' } },
            map: {
              type: 'object',
              description:
                'Only on `status`: the sheet\'s own words to a status code, e.g. ' +
                '`{"VoBo": "esperando_vb"}`. Matched case-insensitively.',
            },
          },
          required: ['op'],
        },
        ColumnMap: {
          type: 'object',
          description:
            'How a row becomes a request (RF-MIG-02), edited by coordination without a deploy. ' +
            'The target\'s data type decides the coercion; a rule may only say what the sheet ' +
            'knows, like which order a date is written in.',
          properties: {
            version: { type: 'integer', default: 1 },
            title: { $ref: '#/components/schemas/ColumnRule' },
            requester: { $ref: '#/components/schemas/ColumnRule' },
            priority: { $ref: '#/components/schemas/ColumnRule' },
            status: {
              allOf: [{ $ref: '#/components/schemas/ColumnRule' }],
              description:
                'Translates the sheet\'s status into a catalogue code, so importing an existing ' +
                'tracker lands with its real state instead of 24 rows pretending to be new. Its ' +
                '`default` is a status CODE, not a cell value.',
            },
            hashColumns: {
              type: 'array',
              items: { type: 'string' },
              description:
                'The row\'s identity. A Forms `Id` column is better than content: correcting a ' +
                'typo then does not look like a new row -- and the edit is invisible, because ' +
                'the state lives here from the import onwards. Omitted, every mapped cell is ' +
                'hashed, and an edit reads as a new row flagged as a probable duplicate.',
              example: ['Id'],
            },
            fields: {
              type: 'object',
              description: 'Keyed by field code of the target version.',
              additionalProperties: { $ref: '#/components/schemas/ColumnRule' },
            },
          },
          required: ['title'],
        },
        SetMappingRequest: {
          type: 'object',
          properties: {
            schemaVersionId: { type: 'integer' },
            columnMap: { $ref: '#/components/schemas/ColumnMap' },
            headers: {
              type: 'array',
              items: {},
              description:
                'The sheet\'s header row, when the caller has it. Every column the map names is ' +
                'then checked against it, which turns a renamed column into a refusal here ' +
                'rather than a surprise on row 200 of an import.',
            },
          },
          required: ['schemaVersionId', 'columnMap'],
        },
        MappingPreview: {
          type: 'object',
          properties: {
            sheet: { $ref: '#/components/schemas/Sheet' },
            schemaVersionId: { type: 'integer' },
            kind: { type: 'string', enum: ['table', 'worksheet'] },
            headers: { type: 'array', items: {} },
            rows: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  index: { type: 'integer' },
                  ok: { type: 'boolean', description: 'False when this row would not import.' },
                  alreadyImported: { type: 'boolean', description: 'Its hash is already known.' },
                  title: { type: ['string', 'null'] },
                  requester: { type: ['string', 'null'] },
                  statusCode: { type: ['string', 'null'] },
                  data: { type: 'object' },
                  errors: { type: 'array', items: { type: 'object' } },
                  warnings: { type: 'array', items: { type: 'object' } },
                },
              },
            },
          },
          required: ['headers', 'rows'],
        },
        SheetImport: {
          type: 'object',
          description: 'One import run. It outlives the response so "why did that row not come in" stays answerable.',
          properties: {
            id: { type: 'integer' },
            sheetId: { type: 'integer' },
            runBy: { type: ['integer', 'null'] },
            runByName: { type: ['string', 'null'] },
            startedAt: { type: 'string', format: 'date-time' },
            finishedAt: { type: ['string', 'null'], format: 'date-time' },
            rowsRead: { type: 'integer', description: 'Rows under the header, before deciding anything.' },
            rowsCreated: { type: 'integer' },
            rowsSkipped: { type: 'integer', description: 'Already imported: the hash is known.' },
            rowsFailed: { type: 'integer' },
            rowsFlagged: { type: 'integer', description: 'Imported, but look like a correction of an earlier row.' },
            errors: {
              type: 'array',
              items: {
                type: 'object',
                properties: { index: { type: 'integer' }, message: { type: 'string' } },
              },
            },
            truncated: { type: 'boolean', readOnly: true, description: 'The sheet is longer than one run reads.' },
            dryRun: { type: 'boolean', readOnly: true },
          },
        },
        Requester: {
          type: 'object',
          properties: {
            name: { type: 'string', example: 'Facultad de Química' },
            uses: { type: 'integer', description: 'Requests plus projects carrying it.', example: 12 },
          },
          required: ['name', 'uses'],
        },
        Folder: {
          type: 'object',
          properties: {
            id: { type: 'integer', example: 12 },
            parentId: { type: ['integer', 'null'], description: 'Null: a root.' },
            name: { type: 'string', example: 'Diseño' },
            ownerId: { type: 'integer' },
            createdAt: { type: 'string', format: 'date-time' },
            empty: {
              type: 'boolean',
              description:
                'Only in a listing (the top folders, a folder\'s subfolders): no live file ' +
                'anywhere beneath it, subfolders included.',
            },
            project: {
              oneOf: [{ $ref: '#/components/schemas/FolderProject' }, { type: 'null' }],
              description: 'Only in a listing: the project whose folder this is.',
            },
            links: {
              type: 'integer',
              description: 'Only in a listing: how many share links on it still work.',
            },
          },
          required: ['id', 'parentId', 'name', 'ownerId'],
        },
        FolderProject: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            key: { type: 'string', example: 'PRY-000012' },
            title: { type: 'string', example: 'Campaña de admisión' },
            closedAt: { type: ['string', 'null'], format: 'date-time' },
            archivedAt: { type: ['string', 'null'], format: 'date-time' },
            filesExpireAt: {
              type: ['string', 'null'],
              format: 'date-time',
              description:
                'When the daily sweep removes its files: retention counted from the close or ' +
                'archive. Null while the project is open.',
            },
          },
          required: ['id', 'key', 'title', 'filesExpireAt'],
        },
        FolderHit: {
          allOf: [
            { $ref: '#/components/schemas/Folder' },
            {
              type: 'object',
              properties: {
                path: {
                  type: 'array',
                  description: 'The folders leading to it, top-down, ending with itself.',
                  items: {
                    type: 'object',
                    properties: { id: { type: 'integer' }, name: { type: 'string' } },
                  },
                },
              },
              required: ['path'],
            },
          ],
        },
        WorkingLink: {
          allOf: [
            { $ref: '#/components/schemas/ShareLink' },
            {
              type: 'object',
              properties: {
                folder: {
                  type: 'object',
                  properties: {
                    id: { type: 'integer' },
                    name: { type: 'string' },
                    project: {
                      oneOf: [{ $ref: '#/components/schemas/FolderProject' }, { type: 'null' }],
                    },
                    path: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: { id: { type: 'integer' }, name: { type: 'string' } },
                      },
                    },
                  },
                },
              },
              required: ['folder'],
            },
          ],
        },
        FileHit: {
          allOf: [
            { $ref: '#/components/schemas/FileEntry' },
            {
              type: 'object',
              properties: {
                path: {
                  type: 'array',
                  description: 'The folders leading to the file, top-down, ending with its own.',
                  items: {
                    type: 'object',
                    properties: { id: { type: 'integer' }, name: { type: 'string' } },
                  },
                },
              },
              required: ['path'],
            },
          ],
        },
        FolderDetail: {
          allOf: [
            { $ref: '#/components/schemas/Folder' },
            {
              type: 'object',
              properties: {
                access: {
                  type: 'string',
                  enum: ['owner', 'write', 'read'],
                  description: 'What the caller may do here. `owner` includes deleting and sharing.',
                },
                project: {
                  oneOf: [{ $ref: '#/components/schemas/FolderProject' }, { type: 'null' }],
                  description: 'The project the folder belongs to: its own, or its nearest ancestor\'s.',
                },
                inherited: {
                  type: ['object', 'null'],
                  description:
                    'Only when `areas` is empty: the grants of the nearest ancestor that has any, ' +
                    'which are the ones in force here.',
                  properties: {
                    folderId: { type: 'integer' },
                    folderName: { type: 'string' },
                    areas: { type: 'array', items: { $ref: '#/components/schemas/FolderGrant' } },
                  },
                },
                folders: { type: 'array', items: { $ref: '#/components/schemas/Folder' } },
                files: { type: 'array', items: { $ref: '#/components/schemas/FileEntry' } },
                areas: { type: 'array', items: { $ref: '#/components/schemas/FolderGrant' } },
              },
            },
          ],
        },
        FileEntry: {
          type: 'object',
          properties: {
            id: { type: 'integer', example: 40 },
            folderId: { type: 'integer' },
            authorId: { type: 'integer' },
            name: { type: 'string', example: 'propuesta final.pdf' },
            size: { type: 'integer', description: 'Bytes.', example: 204800 },
            mime: { type: ['string', 'null'], example: 'application/pdf' },
            hash: {
              type: 'string',
              description: 'SHA-256 of the content. Two files with the same bytes share it.',
            },
            createdAt: { type: 'string', format: 'date-time' },
          },
          required: ['id', 'folderId', 'name', 'size', 'hash'],
        },
        ShareLink: {
          type: 'object',
          description: 'A read-only link to a folder. The token is never listed; only creation returns it.',
          properties: {
            id: { type: 'integer' },
            folderId: { type: 'integer' },
            authorizer: { type: 'integer', description: 'users.id of who issued it.' },
            expiresAt: { type: 'string', format: 'date-time' },
            revokedAt: { type: ['string', 'null'], format: 'date-time' },
            createdAt: { type: 'string', format: 'date-time' },
          },
          required: ['id', 'folderId', 'authorizer', 'expiresAt'],
        },
        InboxItem: {
          type: 'object',
          description: 'An open stage an area still has to hand out: nobody is on it.',
          properties: {
            id: { type: 'integer', description: 'project_stages.id' },
            title: { type: 'string' },
            priority: { type: 'integer', description: "The project's priority." },
            dueOn: { type: ['string', 'null'], format: 'date' },
            projectId: { type: 'integer' },
            projectKey: { type: 'string' },
            projectTitle: { type: 'string' },
            phaseName: { type: 'string' },
          },
        },
        Workload: {
          type: 'object',
          properties: {
            from: { type: 'string', format: 'date' },
            to: { type: 'string', format: 'date' },
            members: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  userId: { type: 'integer' },
                  name: { type: 'string' },
                  isAreaLeader: { type: 'boolean' },
                  openStages: { type: 'integer' },
                  awayDays: {
                    type: 'integer',
                    description: 'Days in the window an approved absence covers. Never the reason (RF-TSK-07).',
                  },
                  awayDates: {
                    type: 'array',
                    items: { type: 'string', format: 'date' },
                    description: 'Those days, YYYY-MM-DD. Never the reason.',
                  },
                  stages: { type: 'array', items: { $ref: '#/components/schemas/LoadStage' } },
                  suggested: { type: 'boolean', description: 'The lightest member not away in the window.' },
                },
              },
            },
          },
        },
        LoadStage: {
          type: 'object',
          description: "An open stage a person is on, in any area.",
          properties: {
            id: { type: 'integer', description: 'project_stages.id' },
            title: { type: 'string' },
            status: { type: 'string', enum: ['pending', 'active', 'waiting_external'] },
            areaName: { type: 'string' },
            phaseName: { type: 'string' },
            projectId: { type: 'integer' },
            projectKey: { type: 'string' },
            projectTitle: { type: 'string' },
            priority: { type: 'integer' },
            dueOn: { type: ['string', 'null'], format: 'date' },
          },
        },
        TaskOverview: {
          type: 'object',
          properties: {
            from: { type: 'string', format: 'date' },
            to: { type: 'string', format: 'date' },
            areas: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'integer' },
                  name: { type: 'string' },
                  unassigned: { type: 'integer', description: 'Open stages with nobody on them.' },
                  late: { type: 'integer', description: 'Of those, the ones whose project is past due.' },
                  members: { $ref: '#/components/schemas/Workload/properties/members' },
                },
              },
            },
          },
        },
        CalendarEvent: {
          type: 'object',
          description: 'One occurrence. A repeating event comes once per occurrence in the span.',
          properties: {
            id: { type: 'integer', description: 'The event; repeated across its occurrences.' },
            kind: { type: 'string', enum: ['stage', 'absence', 'global', 'note', 'due', 'other'] },
            day: { type: 'string', format: 'date', description: 'Only on `due`: the due date of the project, with no time.' },
            noteScope: {
              type: 'string',
              enum: ['personal', 'area', 'global'],
              description: 'Only on notes. A personal note reaches its author alone, coordination included.',
            },
            mine: { type: 'boolean', description: 'Only on notes: the reader wrote it.' },
            type: { type: 'string', example: 'festivo' },
            title: { type: 'string' },
            startsAt: { type: 'string', format: 'date-time' },
            endsAt: { type: 'string', format: 'date-time', description: 'Exclusive; an all-day event ends at the next midnight.' },
            allDay: { type: 'boolean' },
            rule: { type: ['string', 'null'], example: 'FREQ=YEARLY' },
            seriesStartsAt: { type: 'string', format: 'date-time', description: 'Where the series begins, for moving it.' },
            editable: { type: 'boolean', description: 'A global event, which calendar.write may move.' },
            stageId: { type: ['integer', 'null'] },
            projectId: { type: ['integer', 'null'] },
            projectKey: { type: ['string', 'null'] },
            hasCost: { type: 'boolean' },
            inClosure: { type: 'boolean', description: 'RF-CAL-03: a costed project inside a closure window.' },
            areaId: { type: ['integer', 'null'] },
            areaName: { type: ['string', 'null'] },
            userId: { type: ['integer', 'null'] },
            userName: { type: ['string', 'null'] },
          },
        },
        CalendarEventInput: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['festivo', 'general'], default: 'general' },
            title: { type: 'string', maxLength: 300 },
            description: { type: 'string' },
            allDay: { type: 'boolean', default: false },
            startsAt: { type: 'string', format: 'date-time' },
            endsAt: { type: 'string', format: 'date-time' },
            rule: {
              type: ['string', 'null'],
              description: 'Only FREQ=YEARLY or FREQ=WEEKLY;BYDAY=MO,TU,... Anything else is a 400.',
            },
            until: { type: ['string', 'null'], format: 'date-time', description: 'Last occurrence of a repeating event.' },
          },
        },
        CalendarNote: {
          type: 'object',
          properties: {
            id: { type: 'integer', readOnly: true },
            day: { type: 'string', format: 'date' },
            text: { type: 'string', maxLength: 300 },
            scope: { type: 'string', enum: ['personal', 'area', 'global'], default: 'personal' },
            areaId: { type: ['integer', 'null'], description: 'Required for an area note: one the author is in.' },
          },
        },
        PeriodClosure: {
          type: 'object',
          properties: {
            id: { type: 'integer', readOnly: true },
            name: { type: 'string', maxLength: 200, example: 'Cierre 2026-2' },
            startsOn: { type: 'string', format: 'date' },
            endsOn: { type: 'string', format: 'date' },
          },
        },
        Retention: {
          type: 'object',
          properties: {
            months: { type: 'integer', minimum: 1, default: 6 },
            financeMonths: {
              type: 'integer',
              minimum: 1,
              default: 60,
              description: 'How long a file a quote or invoice points at lives after its project ends.',
            },
            financeKeepForever: { type: 'boolean', default: false, description: 'Finance files never expire.' },
            updatedBy: { type: ['integer', 'null'], readOnly: true },
            updatedAt: { type: 'string', format: 'date-time', readOnly: true },
          },
          description: 'On PUT, every field is optional; an omitted one keeps its value.',
        },
        Provider: {
          type: 'object',
          properties: {
            id: { type: 'integer', readOnly: true },
            name: { type: 'string', maxLength: 300, description: 'Unique, case-insensitive, among live providers.' },
            rfc: { type: ['string', 'null'], maxLength: 13 },
            contactName: { type: ['string', 'null'] },
            email: { type: ['string', 'null'] },
            phone: { type: ['string', 'null'] },
            notes: { type: ['string', 'null'] },
            createdAt: { type: 'string', format: 'date-time', readOnly: true },
          },
          required: ['name'],
        },
        Quote: {
          type: 'object',
          properties: {
            id: { type: 'integer', readOnly: true },
            projectId: { type: 'integer', readOnly: true },
            projectKey: { type: ['string', 'null'], readOnly: true },
            providerId: { type: ['integer', 'null'] },
            providerName: { type: ['string', 'null'], readOnly: true },
            entity: { type: ['string', 'null'], description: 'Free text, when the quote is not from a provider.' },
            amount: { type: 'string', example: '1250.50' },
            description: { type: ['string', 'null'] },
            fileId: { type: ['integer', 'null'], description: "A live file in the project's folder." },
            ...CORRECTION_PROPERTIES,
          },
          required: ['amount'],
        },
        Invoice: {
          type: 'object',
          properties: {
            id: { type: 'integer', readOnly: true },
            projectId: { type: 'integer', readOnly: true },
            projectKey: { type: ['string', 'null'], readOnly: true },
            quoteId: { type: ['integer', 'null'], description: 'A quote of the same project.' },
            providerId: { type: ['integer', 'null'] },
            providerName: { type: ['string', 'null'], readOnly: true },
            amount: { type: 'string', example: '300.00' },
            material: { type: ['string', 'null'] },
            invoiceFolio: { type: ['string', 'null'] },
            fiscalFolio: { type: ['string', 'null'], description: 'CFDI UUID; unique among live invoices.' },
            destination: { type: ['string', 'null'] },
            fileId: { type: ['integer', 'null'] },
            oficioId: { type: ['integer', 'null'], readOnly: true, description: 'The oficio carrying it.' },
            ...CORRECTION_PROPERTIES,
          },
          required: ['amount'],
        },
        FinanceStanding: {
          type: 'object',
          properties: {
            projectId: { type: 'integer' },
            key: { type: 'string' },
            title: { type: 'string' },
            hasCost: { type: 'boolean' },
            noFinance: { type: 'boolean', description: 'Then `flags` is always empty.' },
            financeCompletedAt: {
              type: ['string', 'null'],
              format: 'date-time',
              description: 'Finance marked it complete: listed only with `completed=true`, and `flags` is empty.',
            },
            corrections: { type: 'integer', description: 'Records with a pending correction request.' },
            closedAt: { type: ['string', 'null'], format: 'date-time' },
            expectedInvoices: { type: ['integer', 'null'] },
            uploadedInvoices: { type: 'integer' },
            missingInvoices: { type: 'integer' },
            invoiced: { type: 'string' },
            quotes: { type: 'integer' },
            flags: {
              type: 'array',
              items: {
                type: 'string',
                enum: [
                  'missing_invoices',
                  'costed_no_quote',
                  'delivered_no_invoice',
                  'invoice_not_in_oficio',
                  'payment_no_folio',
                  'correction_requested',
                  'no_finance_records',
                ],
              },
            },
          },
        },
        Oficio: {
          type: 'object',
          description: 'RF-FIN-11: a charge to the requesting entity, carrying invoices of one project.',
          properties: {
            id: { type: 'integer', readOnly: true },
            projectId: { type: 'integer', readOnly: true },
            projectKey: { type: 'string', readOnly: true },
            folio: { type: 'string', maxLength: 100, description: 'Unique, case-insensitive, among live oficios.' },
            recipient: { type: ['string', 'null'] },
            amount: { type: 'string', example: '150.50', description: 'Typed; may differ from its invoices.' },
            note: { type: ['string', 'null'] },
            stampedFileId: { type: ['integer', 'null'], description: "The stamped document, a file in the project's folder." },
            invoiceIds: { type: 'array', items: { type: 'integer' }, writeOnly: true },
            ...CORRECTION_PROPERTIES,
            invoices: {
              type: 'array',
              readOnly: true,
              items: {
                type: 'object',
                properties: {
                  id: { type: 'integer' },
                  invoiceFolio: { type: ['string', 'null'] },
                  amount: { type: 'string' },
                },
              },
            },
            invoicesTotal: { type: 'string', readOnly: true },
            amountMismatch: { type: 'boolean', readOnly: true, description: '`amount` differs from `invoicesTotal`.' },
            paidAmount: { type: 'string', readOnly: true, description: 'Sum of its incoming payments.' },
            balance: { type: 'string', readOnly: true },
          },
          required: ['folio', 'amount'],
        },
        Payment: {
          type: 'object',
          description: 'RF-FIN-14: `incoming` pays an oficio, `outgoing` a provider invoice.',
          properties: {
            id: { type: 'integer', readOnly: true },
            projectId: { type: 'integer', readOnly: true },
            direction: { type: 'string', enum: ['incoming', 'outgoing'], description: 'Fixed at creation.' },
            oficioId: { type: ['integer', 'null'], description: 'Required for `incoming`; fixed at creation.' },
            invoiceId: { type: ['integer', 'null'], description: 'Required for `outgoing`; fixed at creation.' },
            providerId: { type: ['integer', 'null'] },
            amount: { type: 'string', example: '40.00' },
            paidOn: { type: ['string', 'null'], format: 'date' },
            trackingFolio: { type: ['string', 'null'], description: 'Folio of the financial system. Null = not delivered.' },
            proofFileId: { type: ['integer', 'null'] },
            note: { type: ['string', 'null'] },
            ...CORRECTION_PROPERTIES,
          },
          required: ['amount'],
        },
        Receipt: {
          type: 'object',
          description: 'RF-FIN-15: a referenced receipt, coordination charging the requesting entity.',
          properties: {
            id: { type: 'integer', readOnly: true },
            projectId: { type: 'integer', readOnly: true },
            quoteId: { type: ['integer', 'null'], description: 'A quote of the same project.' },
            requester: { type: ['string', 'null'] },
            amount: { type: 'string', example: '500.00' },
            reference: { type: ['string', 'null'] },
            concept: { type: ['string', 'null'] },
            fileId: { type: ['integer', 'null'] },
            ...CORRECTION_PROPERTIES,
          },
          required: ['amount'],
        },
        SharedFolder: {
          type: 'object',
          description: 'What a share link shows: names, sizes and types; no owners, authors or hashes.',
          properties: {
            expiresAt: { type: 'string', format: 'date-time' },
            folder: {
              type: 'object',
              properties: {
                id: { type: 'integer' },
                name: { type: 'string' },
                folders: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: { id: { type: 'integer' }, name: { type: 'string' } },
                  },
                },
                files: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      id: { type: 'integer' },
                      name: { type: 'string' },
                      size: { type: 'integer' },
                      mime: { type: ['string', 'null'] },
                      createdAt: { type: 'string', format: 'date-time' },
                    },
                  },
                },
              },
            },
          },
        },
        FolderGrant: {
          type: 'object',
          properties: {
            areaId: { type: 'integer' },
            areaName: { type: 'string', readOnly: true },
            level: { type: 'string', enum: ['read', 'write'] },
          },
          required: ['areaId', 'level'],
        },
        Status: {
          type: 'object',
          properties: {
            id: { type: 'integer', example: 3 },
            areaId: { type: ['integer', 'null'], description: 'Null: the global catalogue.' },
            areaName: { type: ['string', 'null'], readOnly: true },
            code: { type: 'string', example: 'esperando_vb' },
            label: { type: 'string', example: 'Esperando visto bueno' },
            sortOrder: { type: 'integer', example: 30 },
            isTerminal: {
              type: 'boolean',
              description: 'RF-EST-05 validates closing with pending work against these.',
            },
            isActive: { type: 'boolean' },
            isGlobal: { type: 'boolean', readOnly: true },
          },
          required: ['id', 'code', 'label', 'sortOrder', 'isTerminal', 'isActive'],
        },
        CreateStatusRequest: {
          type: 'object',
          properties: {
            areaId: {
              type: ['integer', 'null'],
              description: 'Omitted or null creates a global status. An area may reuse a global code.',
            },
            code: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,49}$', example: 'en_prensa' },
            label: { type: 'string', maxLength: 200, example: 'En prensa' },
            sortOrder: { type: 'integer', default: 0 },
            isTerminal: { type: 'boolean', default: false },
          },
          required: ['code', 'label'],
        },
        UpdateStatusRequest: {
          type: 'object',
          description:
            'At least one key. `code` and `areaId` are not editable: they are what existing ' +
            'requests and projects were filed under.',
          properties: {
            label: { type: 'string', maxLength: 200 },
            sortOrder: { type: 'integer' },
            isTerminal: { type: 'boolean' },
            isActive: { type: 'boolean' },
          },
        },
        DataType: {
          type: 'object',
          properties: {
            id: { type: 'integer', example: 5 },
            code: { type: 'string', example: 'quantity' },
            name: { type: 'string', example: 'Cantidad' },
            baseType: { type: 'string', example: 'number' },
            properties: { type: 'object', example: { integer: true, min: 0 } },
            isActive: { type: 'boolean' },
            createdAt: { type: 'string', format: 'date-time' },
          },
          required: ['id', 'code', 'name', 'baseType', 'properties', 'isActive'],
        },
        SchemaField: {
          type: 'object',
          description:
            'One field of a format. `code` is snake_case and unique across BOTH sections: it ' +
            'is the key in `requests.data`, the target a sheet column map names, and the ' +
            '`project_field_values.key` the value lands under when the request is converted.',
          properties: {
            code: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,99}$', example: 'd_entrega' },
            name: { type: 'string', example: 'Fecha de entrega' },
            type: { type: 'string', description: 'A data_types.code.', example: 'date' },
            note: {
              type: 'string',
              default: '',
              description: 'The human hint shown beside the field.',
              example: 'Documento PDF con la firma de Alma',
            },
            required: { type: 'boolean', default: false, example: true },
            choices: {
              type: 'array',
              items: { type: 'string', maxLength: 200 },
              description: 'Only on a `choice` field, where it is required and non-empty: the answers it offers.',
              example: ['Hoja membretada', 'Tarjeta'],
            },
            multiple: {
              type: 'boolean',
              default: false,
              description: 'Only on a `choice` field: the value is a list of choices instead of one.',
            },
            internal: {
              type: 'boolean',
              default: false,
              description:
                'Staff fill it, never the requester: the public form hides it and drops any value ' +
                'sent for it. Sent only when true, and an internal field cannot be required.',
            },
            baseType: {
              type: ['string', 'null'],
              readOnly: true,
              description:
                "The type's base_type from the catalogue, so a client that only cares about " +
                'string-vs-number need not know the codes. Never sent on a write.',
              example: 'date',
            },
          },
          required: ['code', 'name', 'type'],
        },
        FormLink: {
          type: 'object',
          description:
            'A public link to a format (RF-SOL-01, RF-MIG-01). The server looks it up by the hash ' +
            'of its token and keeps the token encrypted, so the list can copy the link again.',
          properties: {
            id: { type: 'integer' },
            schemaId: { type: 'integer' },
            sheetId: { type: ['integer', 'null'], description: 'The workbook each answer is appended to.' },
            sheetName: { type: ['string', 'null'] },
            createdBy: { type: 'integer' },
            createdByName: { type: ['string', 'null'] },
            createdAt: { type: 'string', format: 'date-time' },
            revokedAt: { type: ['string', 'null'], format: 'date-time' },
            responses: { type: 'integer', description: 'Requests that came through it.' },
            token: { type: ['string', 'null'], description: 'Null on a link made before the server kept it.' },
          },
        },
        FieldKey: {
          type: 'object',
          description:
            'One entry of the field vocabulary. A key is what the value is stored under in ' +
            '`requests.data` and `project_field_values`, so it means one thing system-wide: ' +
            'publishing it with another type is refused.',
          properties: {
            key: { type: 'string', example: 'numero_orden' },
            name: { type: 'string', description: 'Its most recent name.', example: 'Número de orden' },
            type: { type: 'string', description: 'A data_types.code. Fixed once published.', example: 'text' },
            note: { type: 'string', example: 'Lo genera diseño y lo ocupa facturación de imprenta' },
            source: {
              type: 'string',
              enum: ['format', 'registered'],
              description: 'Declared by a format, or registered on its own for a stage to ask for or deliver.',
            },
            schemaCount: { type: 'integer', description: 'How many formats declare it.', example: 2 },
            schemas: {
              type: 'array',
              items: { type: 'string' },
              description: 'The formats that declare it, by name.',
            },
          },
          required: ['key', 'name', 'type', 'schemaCount'],
        },
        SchemaFields: {
          type: 'object',
          description:
            'What a format asks for, in two sections: `deliverables` is what the area must ' +
            'produce, `information` what the requester states. Each is an ordered array -- ' +
            'arrays rather than objects keyed by code because jsonb does not preserve object ' +
            'key order. Both keys are required; either may be empty, but not both.',
          properties: {
            deliverables: { type: 'array', items: { $ref: '#/components/schemas/SchemaField' } },
            information: { type: 'array', items: { $ref: '#/components/schemas/SchemaField' } },
          },
          required: ['deliverables', 'information'],
          example: {
            deliverables: [
              { code: 'doc_cot', name: 'Documento de cotización', type: 'document', note: 'PDF con la firma de Alma', required: true },
              { code: 'd_entrega', name: 'Fecha de entrega', type: 'date', note: '', required: true },
            ],
            information: [
              { code: 'inst_pet', name: 'Institución que hace la petición', type: 'text', note: '', required: true },
              { code: 'cant_mat', name: 'Cantidad de material', type: 'quantity', note: 'Cantidad total solicitada', required: false },
            ],
          },
        },
        Schema: {
          type: 'object',
          properties: {
            id: { type: 'integer', example: 1 },
            code: { type: 'string', example: 'project_brief' },
            name: { type: 'string', example: 'Project Brief' },
            isActive: { type: 'boolean', example: true },
            createdAt: { type: 'string', format: 'date-time' },
            version: { type: ['integer', 'null'], example: 1 },
            fields: { oneOf: [{ $ref: '#/components/schemas/SchemaFields' }, { type: 'null' }] },
            publishedAt: { type: ['string', 'null'], format: 'date-time' },
            publishedBy: { type: ['integer', 'null'], example: 12 },
            schemaVersionId: { type: ['integer', 'null'], example: 1 },
          },
          required: ['id', 'code', 'name', 'isActive', 'createdAt'],
        },
        SchemaVersion: {
          type: 'object',
          properties: {
            id: { type: 'integer', example: 2 },
            schemaId: { type: 'integer', example: 1 },
            version: { type: 'integer', example: 2 },
            fields: { $ref: '#/components/schemas/SchemaFields' },
            publishedAt: { type: ['string', 'null'], format: 'date-time' },
            publishedBy: { type: ['integer', 'null'], example: 12 },
            schemaCode: { type: 'string', description: 'Only when read by version id.', example: 'papel_institucional' },
            schemaName: { type: 'string', description: 'Only when read by version id.' },
            schemaIsActive: { type: 'boolean', description: 'Only when read by version id.' },
          },
          required: ['id', 'schemaId', 'version', 'fields'],
        },
        CreateSchemaRequest: {
          type: 'object',
          description: 'The publisher is the session; a `publishedBy` in the body is ignored.',
          properties: {
            code: { type: 'string', maxLength: 50, example: 'papel_institucional' },
            name: { type: 'string', maxLength: 300, example: 'Papel institucional' },
            fields: { $ref: '#/components/schemas/SchemaFields' },
          },
          required: ['code', 'name', 'fields'],
        },
        CreateSchemaVersionRequest: {
          type: 'object',
          properties: {
            fields: { $ref: '#/components/schemas/SchemaFields' },
          },
          required: ['fields'],
        },
        CloneSchemaRequest: {
          type: 'object',
          properties: {
            code: { type: 'string', maxLength: 50, example: 'papel_institucional_fcq' },
            name: { type: 'string', maxLength: 300, example: 'Papel institucional FCQ' },
          },
          required: ['code', 'name'],
        },
        UpdateSchemaRequest: {
          type: 'object',
          description: 'At least one of the two. Fields are never edited here: publish a version.',
          properties: {
            name: { type: 'string', maxLength: 300 },
            isActive: { type: 'boolean' },
          },
        },
        FlowStage: {
          type: 'object',
          properties: {
            id: { type: 'integer', example: 14 },
            seq: { type: 'integer', description: 'Position within the phase.', example: 1 },
            areaId: { type: 'integer', example: 3 },
            areaName: { type: 'string', example: 'Diseño Gráfico' },
            title: { type: 'string', example: 'Propuesta de diseño' },
            defaultAssigneeId: { type: ['integer', 'null'], example: 7 },
            defaultAssigneeName: { type: ['string', 'null'], example: 'Daniel Ibarra' },
            inputs: { type: 'array', items: { type: 'string' }, example: ['cotizacion'] },
            outputs: { type: 'array', items: { type: 'string' }, example: ['propuesta_pdf'] },
            inputNote: { type: ['string', 'null'], example: 'Cotización firmada' },
            outputNote: { type: ['string', 'null'], example: 'PDF de propuesta' },
            estimatedDays: { type: 'integer', example: 4 },
          },
          required: ['id', 'seq', 'areaId', 'title', 'inputs', 'outputs', 'estimatedDays'],
        },
        FlowPhase: {
          type: 'object',
          properties: {
            id: { type: 'integer', example: 6 },
            seq: { type: 'integer', example: 1 },
            name: { type: 'string', example: 'Diseño' },
            stages: { type: 'array', items: { $ref: '#/components/schemas/FlowStage' } },
          },
          required: ['id', 'seq', 'name', 'stages'],
        },
        Workflow: {
          type: 'object',
          description:
            'A template with its latest version. A single read carries `phases`; the list ' +
            'carries `phaseCount` and `stageCount` instead.',
          properties: {
            id: { type: 'integer', example: 1 },
            code: { type: 'string', example: 'manual_identidad' },
            name: { type: 'string', example: 'Manual de identidad' },
            isActive: { type: 'boolean' },
            createdAt: { type: 'string', format: 'date-time' },
            workflowVersionId: { type: ['integer', 'null'], example: 3 },
            version: { type: ['integer', 'null'], example: 2 },
            publishedAt: { type: ['string', 'null'], format: 'date-time' },
            publishedBy: { type: ['integer', 'null'] },
            publishedByName: { type: ['string', 'null'] },
            phases: { type: 'array', items: { $ref: '#/components/schemas/FlowPhase' } },
            phaseCount: { type: 'integer' },
            stageCount: { type: 'integer' },
          },
          required: ['id', 'code', 'name', 'isActive', 'createdAt'],
        },
        WorkflowVersion: {
          type: 'object',
          description:
            'One published version. Read by its own id it carries its template\'s `code`, ' +
            '`name`, `isActive` and `phases`; in a version list, the counts instead.',
          properties: {
            id: { type: 'integer', example: 3 },
            workflowId: { type: 'integer', example: 1 },
            version: { type: 'integer', example: 2 },
            publishedAt: { type: 'string', format: 'date-time' },
            publishedBy: { type: ['integer', 'null'] },
            publishedByName: { type: ['string', 'null'] },
            code: { type: 'string' },
            name: { type: 'string' },
            isActive: { type: 'boolean' },
            phases: { type: 'array', items: { $ref: '#/components/schemas/FlowPhase' } },
            phaseCount: { type: 'integer' },
            stageCount: { type: 'integer' },
          },
          required: ['id', 'workflowId', 'version', 'publishedAt'],
        },
        FlowStageInput: {
          type: 'object',
          properties: {
            areaId: { type: 'integer' },
            title: { type: 'string', maxLength: 300 },
            defaultAssigneeId: {
              type: ['integer', 'null'],
              description: 'Must be an active member of the area when the version is published.',
            },
            inputs: { type: 'array', items: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,99}$' } },
            outputs: { type: 'array', items: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,99}$' } },
            inputNote: { type: ['string', 'null'], maxLength: 2000 },
            outputNote: { type: ['string', 'null'], maxLength: 2000 },
            estimatedDays: { type: 'integer', minimum: 1, maximum: 365 },
          },
          required: ['areaId', 'title', 'estimatedDays'],
        },
        FlowPhaseInput: {
          type: 'object',
          description: 'Phases and their stages take their order from their position in the arrays.',
          properties: {
            name: { type: 'string', maxLength: 100 },
            stages: {
              type: 'array',
              minItems: 1,
              maxItems: 30,
              items: { $ref: '#/components/schemas/FlowStageInput' },
            },
          },
          required: ['name', 'stages'],
        },
        CreateWorkflowRequest: {
          type: 'object',
          description: 'The publisher is the session; a `publishedBy` in the body is ignored.',
          properties: {
            code: { type: 'string', maxLength: 50, example: 'manual_identidad' },
            name: { type: 'string', maxLength: 300, example: 'Manual de identidad' },
            phases: {
              type: 'array',
              minItems: 1,
              maxItems: 30,
              items: { $ref: '#/components/schemas/FlowPhaseInput' },
            },
          },
          required: ['code', 'name', 'phases'],
        },
        PublishWorkflowVersionRequest: {
          type: 'object',
          description: 'The whole content of the new version; nothing is merged with the previous one.',
          properties: {
            phases: {
              type: 'array',
              minItems: 1,
              maxItems: 30,
              items: { $ref: '#/components/schemas/FlowPhaseInput' },
            },
          },
          required: ['phases'],
        },
        CloneWorkflowRequest: {
          type: 'object',
          properties: {
            code: { type: 'string', maxLength: 50, example: 'manual_identidad_fcq' },
            name: { type: 'string', maxLength: 300, example: 'Manual de identidad FCQ' },
          },
          required: ['code', 'name'],
        },
        UpdateWorkflowRequest: {
          type: 'object',
          description: 'At least one of the two. The content is never edited here: publish a version.',
          properties: {
            name: { type: 'string', maxLength: 300 },
            isActive: { type: 'boolean' },
          },
        },
        ...EXTRA_SCHEMAS,
      },
      responses: {
        Unauthorized: errorResponse(
          'No token, or a token that is malformed, expired or signed by someone else. 401 ' +
            'rather than 403 on purpose: it tells the frontend to log in again.',
          'No token provided.',
        ),
        Forbidden: errorResponse(
          'Authenticated, and still not allowed. Two messages: `Insufficient role for this ' +
            'resource.` from a route gated on the role name (users, roles), and `Missing ' +
            'permission: <code>.` from one gated on a permission the role does not hold ' +
            '(areas writes need `area.manage`; the microsoft and spreadsheets routers need ' +
            '`spreadsheet.read` and `spreadsheet.write`).',
          'Insufficient role for this resource.',
        ),
      },
    },
    paths: {
      '/': {
        get: {
          tags: ['service'],
          summary: 'Readiness ping',
          description:
            'Touches no database, so it answers even when Postgres is gone. That is the ' +
            'division of labour with /api/health, which answers whether it is reachable.',
          security: [],
          responses: {
            200: {
              description: 'The process is up.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      name: { type: 'string' },
                      status: { type: 'string' },
                    },
                    required: ['name', 'status'],
                  },
                  example: { name: 'imagenuaq-api', status: 'up' },
                },
              },
            },
          },
        },
      },
      '/api/health': {
        get: {
          tags: ['service'],
          summary: 'Database and file-store reachability',
          security: [],
          responses: {
            200: {
              description: 'Postgres and MinIO answered.',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/HealthReport' },
                  example: {
                    status: 'ok',
                    database: { reachable: true, latencyMs: 3 },
                    storage: { reachable: true, latencyMs: 4 },
                    uptime: 412.7,
                  },
                },
              },
            },
            503: {
              description:
                'Postgres or MinIO did not answer. The body is the same shape as the 200 -- the ' +
                'report is the response, not an error.',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/HealthReport' },
                  example: {
                    status: 'degraded',
                    database: { reachable: false, error: 'ECONNREFUSED' },
                    storage: { reachable: true, latencyMs: 4 },
                    uptime: 412.7,
                  },
                },
              },
            },
          },
        },
      },
      '/api/auth/login': {
        post: {
          tags: ['auth'],
          summary: 'Exchange an email and password for a session token',
          security: [],
          requestBody: {
            required: true,
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/LoginRequest' } },
            },
          },
          responses: {
            200: {
              description: 'A seven-day session token and the identity it carries.',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/SessionResponse' },
                },
              },
            },
            400: errorResponse('A field is missing.', 'Email and password are required.'),
            401: errorResponse(
              'One message for "no such email", "no password set" and "wrong password". ' +
                'Splitting them would tell an attacker which addresses are worth guessing at.',
              'Invalid email or password.',
            ),
          },
        },
      },
      '/api/auth/me': {
        get: {
          tags: ['auth'],
          summary: 'Who the presented token says you are',
          description:
            'The cheap way for a client to find out whether a stored token is still good. ' +
            'Reads the token only; it does not re-read the account behind it.',
          responses: {
            200: {
              description: 'The subject of the token.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      user: { $ref: '#/components/schemas/SessionUser' },
                      permissions: {
                        type: 'array',
                        items: { type: 'string' },
                        description: "The role's live permission codes, for the client to show what it may use.",
                      },
                    },
                    required: ['user', 'permissions'],
                  },
                },
              },
            },
            401: { $ref: '#/components/responses/Unauthorized' },
          },
        },
        patch: {
          tags: ['auth'],
          summary: 'Edit your own name, address or birthday',
          description:
            'The id is taken from the session, never from a parameter, so there is no path ' +
            'by which one person reaches another row. The same token keeps working with the new name: ' +
            'verifyToken() re-reads the row on every request.',
          requestBody: jsonBody('UpdateProfileRequest'),
          responses: {
            200: wrapped('The record as it now stands.', 'user', 'UserAdmin'),
            400: errorResponse(
              'An empty name, a malformed address, or one over the length limit.',
              'A valid email address is required.',
            ),
            401: UNAUTHORIZED,
            409: errorResponse(
              'The address belongs to another live account.',
              'A user with that email address already exists.',
            ),
          },
        },
      },
      '/api/auth/me/profile': {
        get: {
          tags: ['auth'],
          summary: 'Your own record, in full',
          description:
            'The shape an admin sees, with birthday and contract type: the narrower shape ' +
            'hides those from colleagues (RF-USR-03), not from the person they describe.',
          responses: {
            200: wrapped('The record behind the session.', 'user', 'UserAdmin'),
            401: UNAUTHORIZED,
          },
        },
      },
      '/api/auth/me/password': {
        put: {
          tags: ['auth'],
          summary: 'Change your own password',
          description:
            'The current password is checked first, so an unattended session cannot be ' +
            'turned into a permanent takeover. Other open sessions are NOT signed out: ' +
            'token_version is left alone so the session making the change survives it.',
          requestBody: jsonBody('ChangePasswordRequest'),
          responses: {
            204: { description: 'Changed. The old password no longer logs in.' },
            400: errorResponse(
              'A field is missing, or the new password is under eight characters.',
              'Password must be at least 8 characters long.',
            ),
            401: errorResponse(
              'No session, or the current password does not match.',
              'Current password is incorrect.',
            ),
          },
        },
      },
      '/api/auth/me/picture': {
        get: {
          tags: ['auth'],
          summary: 'Your own profile picture',
          responses: {
            200: {
              description: 'The image bytes, as the type they were uploaded with.',
              content: {
                'image/png': { schema: { type: 'string', format: 'binary' } },
                'image/jpeg': { schema: { type: 'string', format: 'binary' } },
                'image/webp': { schema: { type: 'string', format: 'binary' } },
              },
            },
            401: UNAUTHORIZED,
            404: errorResponse('No picture set.', 'No profile picture set.'),
          },
        },
        put: {
          tags: ['auth'],
          summary: 'Replace your own profile picture',
          description:
            'The body is the raw image, not multipart, as on PUT /api/users/{id}/picture. ' +
            'Capped at 2 MB.',
          requestBody: {
            required: true,
            content: {
              'image/png': { schema: { type: 'string', format: 'binary' } },
              'image/jpeg': { schema: { type: 'string', format: 'binary' } },
              'image/webp': { schema: { type: 'string', format: 'binary' } },
            },
          },
          responses: {
            204: { description: 'Stored.' },
            400: errorResponse(
              'The body is empty or the type is not one of the three accepted.',
              'Content-Type must be one of: image/png, image/jpeg, image/webp.',
            ),
            401: UNAUTHORIZED,
            413: errorResponse('The image is larger than 2 MB.'),
          },
        },
        delete: {
          tags: ['auth'],
          summary: 'Remove your own profile picture',
          responses: {
            204: { description: 'Removed, or there was nothing to remove.' },
            401: UNAUTHORIZED,
          },
        },
      },
      '/api/auth/activate': {
        post: {
          tags: ['auth'],
          summary: 'Redeem an invitation: choose a password and get a session',
          description:
            'Public by design, and not a hole: the invite token is the credential, it was ' +
            'minted for one specific account by an admin, and it stops working the moment ' +
            'the password is set. Requiring a session here would be circular -- the caller ' +
            'has no way to get one yet.',
          security: [],
          requestBody: {
            required: true,
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ActivateRequest' } },
            },
          },
          responses: {
            200: {
              description: 'The account now has a password, and this is its first session.',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/SessionResponse' },
                },
              },
            },
            400: errorResponse(
              'No token, or a password under eight characters.',
              'Password must be at least 8 characters long.',
            ),
            401: errorResponse(
              'The token is malformed, expired, or a session token rather than an invite ' +
                '-- the `purpose` claim is what keeps the two apart.',
              'Invalid or expired invitation.',
            ),
            409: errorResponse(
              'The account already has a password. Re-activating would be a password reset ' +
                'by another name, and this flow is not one.',
              'This invitation has already been used.',
            ),
          },
        },
      },
      '/api/users': {
        get: {
          tags: ['users'],
          summary: 'List staff',
          description:
            'Any signed-in caller: RF-USR-03 lets everyone see their colleagues. An admin ' +
            'additionally gets contract type, birthday and timestamps, and is the only ' +
            'caller for whom `includeDeleted` is honoured.',
          parameters: [
            {
              name: 'areaId',
              in: 'query',
              schema: { type: 'integer', minimum: 1 },
              description: 'Only members of this area.',
            },
            {
              name: 'roleId',
              in: 'query',
              schema: { type: 'integer', minimum: 1 },
            },
            {
              name: 'includeDeleted',
              in: 'query',
              schema: { type: 'boolean' },
              description: 'Admin only; ignored for anybody else.',
            },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } },
          ],
          responses: {
            200: jsonResponse('A page of staff.', 'UserListResponse'),
            400: errorResponse(
              'A filter is not a positive integer.',
              'areaId must be a positive integer.',
            ),
            401: UNAUTHORIZED,
          },
        },
        post: {
          tags: ['users'],
          summary: 'Create a staff account and mint its invitation',
          description:
            'Admin only. The account is created with **no password**; the `inviteToken` in ' +
            'the response is how its owner sets one. Promotion to admin is deliberately ' +
            'absent from the API -- the first admin, and any lockout, comes from ' +
            '`npm run admin:create`.',
          requestBody: {
            required: true,
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/CreateUserRequest' } },
            },
          },
          responses: {
            201: {
              description: 'The account, and the one-time invitation for it.',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/CreateUserResponse' },
                },
              },
            },
            400: errorResponse(
              'A field is missing or malformed, or names a role, contract type or area that ' +
                'does not exist.',
              'roleId is required.',
            ),
            401: { $ref: '#/components/responses/Unauthorized' },
            403: { $ref: '#/components/responses/Forbidden' },
            409: errorResponse(
              'The address belongs to a live account. A soft-deleted one does not collide ' +
                '-- the unique index is partial.',
              'A user with that email address already exists.',
            ),
          },
        },
      },
      '/api/users/{id}/invite': {
        post: {
          tags: ['users'],
          summary: 'Re-issue an invitation for an account that never activated',
          description:
            'Invites expire in three days and arrive by email or chat, so the first one ' +
            'going astray is ordinary. Without this the only remedy would be deleting and ' +
            'recreating the user, which changes their id and orphans anything already ' +
            'assigned to them.',
          parameters: [
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'integer', minimum: 1 },
              description: 'users.id',
            },
          ],
          responses: {
            200: {
              description:
                'A fresh invitation. The previous one keeps working until it expires.',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/InviteResponse' },
                },
              },
            },
            400: errorResponse('The id is not a positive integer.', 'Invalid user id.'),
            401: { $ref: '#/components/responses/Unauthorized' },
            403: { $ref: '#/components/responses/Forbidden' },
            404: errorResponse('No such user.', 'User not found.'),
            409: errorResponse(
              'The account already has a password, so there is nothing to invite it to.',
              'This account is already active.',
            ),
          },
        },
      },
      '/api/users/{id}/role': {
        put: {
          tags: ['users'],
          summary: "Change a person's role",
          description:
            'Needs `user.role` (RF-USR-02). Nobody changes their own role, and only an admin ' +
            'gives or removes the admin role. The new permissions apply from the next request.',
          parameters: [pathId('id', 'users.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['roleId'],
                  properties: { roleId: { type: 'integer', minimum: 1 } },
                },
              },
            },
          },
          responses: {
            200: wrapped('The person with the new role.', 'user', 'UserAdmin'),
            400: errorResponse(
              'A bad id, an unknown role, or the caller\'s own account.',
              'You cannot change your own role.',
            ),
            401: UNAUTHORIZED,
            403: errorResponse(
              'Missing `user.role`, or a non-admin touching the admin role.',
              'Only an admin gives or removes the admin role.',
            ),
            404: errorResponse('No such user.', 'User not found.'),
          },
        },
      },
      '/api/users/notes/counts': {
        get: {
          tags: ['users'],
          summary: 'How many private notes the caller keeps on each person',
          description: 'Needs `user.role`, the permission that opens «Empleados». Only the author reads, edits or deletes a note; another admin sees none (DATAMODEL.md §2.24). The audit records who wrote about whom, never the text.',
          responses: {
            200: {
              description: 'A map of users.id to how many notes the caller keeps on them.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { counts: { type: 'object', additionalProperties: { type: 'integer' } } },
                  },
                },
              },
            },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
      },
      '/api/users/{id}/notes': {
        get: {
          tags: ['users'],
          summary: 'Private notes of the caller about a person, newest first',
          description: 'Needs `user.role`, the permission that opens «Empleados». Only the author reads, edits or deletes a note; another admin sees none (DATAMODEL.md §2.24). The audit records who wrote about whom, never the text.',
          parameters: [pathId('id', 'users.id')],
          responses: {
            200: {
            description: 'Notes of the caller about this person. Never those of another author.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { notes: { type: 'array', items: {
                  type: 'object',
                  properties: {
                    id: { type: 'integer' },
                    subjectId: { type: 'integer', description: 'users.id the note is about' },
                    body: { type: 'string', maxLength: 5000 },
                    createdAt: { type: 'string', format: 'date-time' },
                    updatedAt: { type: 'string', format: 'date-time' },
                  },
                } } },
                },
              },
            },
          },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such user.', 'User not found.'),
          },
        },
        post: {
          tags: ['users'],
          summary: 'Write a private note about a person',
          description: 'Needs `user.role`, the permission that opens «Empleados». Only the author reads, edits or deletes a note; another admin sees none (DATAMODEL.md §2.24). The audit records who wrote about whom, never the text.',
          parameters: [pathId('id', 'users.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['body'],
                  properties: { body: { type: 'string', minLength: 1, maxLength: 5000 } },
                },
              },
            },
          },
          responses: {
            201: {
            description: 'The note.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { note: {
                  type: 'object',
                  properties: {
                    id: { type: 'integer' },
                    subjectId: { type: 'integer', description: 'users.id the note is about' },
                    body: { type: 'string', maxLength: 5000 },
                    createdAt: { type: 'string', format: 'date-time' },
                    updatedAt: { type: 'string', format: 'date-time' },
                  },
                } },
                },
              },
            },
          },
            400: errorResponse('An empty or too long body.', 'body is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such user.', 'User not found.'),
          },
        },
      },
      '/api/users/{id}/notes/{noteId}': {
        patch: {
          tags: ['users'],
          summary: 'Rewrite a note of the caller',
          description: 'Needs `user.role`, the permission that opens «Empleados». Only the author reads, edits or deletes a note; another admin sees none (DATAMODEL.md §2.24). The audit records who wrote about whom, never the text.',
          parameters: [pathId('id', 'users.id'), { name: 'noteId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 }, description: 'staff_notes.id' }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['body'],
                  properties: { body: { type: 'string', minLength: 1, maxLength: 5000 } },
                },
              },
            },
          },
          responses: {
            200: {
            description: 'The rewritten note.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { note: {
                  type: 'object',
                  properties: {
                    id: { type: 'integer' },
                    subjectId: { type: 'integer', description: 'users.id the note is about' },
                    body: { type: 'string', maxLength: 5000 },
                    createdAt: { type: 'string', format: 'date-time' },
                    updatedAt: { type: 'string', format: 'date-time' },
                  },
                } },
                },
              },
            },
          },
            400: errorResponse('An empty or too long body.', 'body is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such note of the caller, including a note by another author.', 'Note not found.'),
          },
        },
        delete: {
          tags: ['users'],
          summary: 'Delete a note of the caller',
          description: 'Needs `user.role`, the permission that opens «Empleados». Only the author reads, edits or deletes a note; another admin sees none (DATAMODEL.md §2.24). The audit records who wrote about whom, never the text.',
          parameters: [pathId('id', 'users.id'), { name: 'noteId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 }, description: 'staff_notes.id' }],
          responses: {
            204: { description: 'Deleted.' },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such note of the caller, including a note by another author.', 'Note not found.'),
          },
        },
      },
      '/api/users/search': {
        get: {
          tags: ['users'],
          summary: 'Search staff by name or address',
          description:
            'Declared before `/api/users/{id}` so Express does not capture `search` as an ' +
            'id. Returns the narrow shape a picker needs, never the admin one.',
          parameters: [
            {
              name: 'q',
              in: 'query',
              required: true,
              schema: { type: 'string', minLength: 2 },
              description: 'Matched as a substring of the name or the address.',
            },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200 } },
          ],
          responses: {
            200: wrapped('The matches.', 'users', 'UserSearchResult', true),
            400: errorResponse(
              'The query is shorter than two characters.',
              'Search query must be at least 2 characters.',
            ),
            401: UNAUTHORIZED,
          },
        },
      },
      '/api/users/{id}': {
        get: {
          tags: ['users'],
          summary: 'One staff member',
          parameters: [pathId('id', 'users.id')],
          responses: {
            200: wrapped('The user, wider when the caller is an admin.', 'user', 'UserAdmin'),
            400: errorResponse('The id is not a positive integer.', 'Invalid user id.'),
            401: UNAUTHORIZED,
            404: errorResponse('No such user, or it is soft-deleted.', 'User not found.'),
          },
        },
        patch: {
          tags: ['users'],
          summary: 'Edit a staff account',
          description:
            'Admin only. Partial: the current row is read and merged, so omitting a key ' +
            'leaves it alone.',
          parameters: [pathId('id', 'users.id')],
          requestBody: jsonBody('UpdateUserRequest'),
          responses: {
            200: wrapped('The updated user.', 'user', 'UserAdmin'),
            400: errorResponse(
              'A field is malformed, or names a contract type, area or schedule that does ' +
                'not exist.',
              'Unknown contractTypeId.',
            ),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such user.', 'User not found.'),
            409: errorResponse(
              'The address belongs to another live account.',
              'A user with that email address already exists.',
            ),
          },
        },
        delete: {
          tags: ['users'],
          summary: 'Soft-delete a staff account and revoke its sessions',
          description:
            'Admin only. Sets `deleted_at` and bumps `token_version` in the same ' +
            'statement, so the account stops working immediately rather than when its ' +
            'token expires. The address becomes reusable -- the unique index is partial.',
          parameters: [pathId('id', 'users.id')],
          responses: {
            200: wrapped('The account as it stood when deleted.', 'user', 'UserAdmin'),
            400: errorResponse('The id is not a positive integer.', 'Invalid user id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such user, or it was already deleted.', 'User not found.'),
          },
        },
      },
      '/api/users/{id}/picture': {
        get: {
          tags: ['users'],
          summary: 'A profile picture',
          description: 'Served back as the type it was uploaded with.',
          parameters: [pathId('id', 'users.id')],
          responses: {
            200: {
              description: 'The image bytes.',
              content: {
                'image/png': { schema: { type: 'string', format: 'binary' } },
                'image/jpeg': { schema: { type: 'string', format: 'binary' } },
                'image/webp': { schema: { type: 'string', format: 'binary' } },
              },
            },
            400: errorResponse('The id is not a positive integer.', 'Invalid user id.'),
            401: UNAUTHORIZED,
            404: errorResponse('No such user, or no picture set.', 'No profile picture set.'),
          },
        },
        put: {
          tags: ['users'],
          summary: 'Replace a profile picture',
          description:
            'Admin only. The body is the raw image, not multipart -- the framework has its ' +
            'own express.raw() parser, so no upload dependency is needed. Capped at 2 MB.',
          parameters: [pathId('id', 'users.id')],
          requestBody: {
            required: true,
            content: {
              'image/png': { schema: { type: 'string', format: 'binary' } },
              'image/jpeg': { schema: { type: 'string', format: 'binary' } },
              'image/webp': { schema: { type: 'string', format: 'binary' } },
            },
          },
          responses: {
            204: { description: 'Stored.' },
            400: errorResponse(
              'The body is empty or the type is not one of the three accepted.',
              'Content-Type must be one of: image/png, image/jpeg, image/webp.',
            ),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such user.', 'User not found.'),
            413: errorResponse('The image is larger than 2 MB.'),
          },
        },
        delete: {
          tags: ['users'],
          summary: 'Remove a profile picture',
          description: 'Admin only. Clears the bytes and the type together.',
          parameters: [pathId('id', 'users.id')],
          responses: {
            204: { description: 'Removed, or there was nothing to remove.' },
            400: errorResponse('The id is not a positive integer.', 'Invalid user id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such user.', 'User not found.'),
          },
        },
      },

      '/api/areas': {
        get: {
          tags: ['areas'],
          summary: 'List every area',
          description:
            'Flat and alphabetical. The nesting is a separate read -- see ' +
            '`/api/areas/orgchart` -- because a picker wants the list and a chart wants the ' +
            'tree, and neither should pay for the other.',
          parameters: [
            { name: 'includeRetired', in: 'query', schema: { type: 'string', enum: ['true'] } },
          ],
          responses: {
            200: wrapped('Every area, by name.', 'areas', 'Area', true),
            401: UNAUTHORIZED,
          },
        },
        post: {
          tags: ['areas'],
          summary: 'Create an area',
          description:
            'Needs area.manage. RF-USR-09: new areas and coordinations without a deploy. ' +
            '`leaderUserId` and `parentAreaId` are written in the same statement as the ' +
            'area. Omit `parentAreaId` to hang it under DEFAULT_AREA; send null for a root.',
          requestBody: jsonBody('CreateAreaRequest'),
          responses: {
            201: wrapped('The created area, with `parentAreaId` as written.', 'area', 'Area'),
            400: errorResponse(
              'The name is missing or too long, leaderUserId names no user, or ' +
                'parentAreaId names no area.',
              'Area name is required (200 characters or fewer).',
            ),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            409: errorResponse(
              'The name is taken. `uq_areas_name` is a plain unique index, not a partial ' +
                'one: areas have no deleted_at, because a referenced row cannot be deleted.',
              'An area with that name already exists.',
            ),
          },
        },
      },
      '/api/areas/orgchart': {
        get: {
          tags: ['areas'],
          summary: 'The whole organisation as a forest of nested areas',
          description:
            'Two queries, whatever the size: the tree, then every member of every area in ' +
            'it. Each node carries its own `children`, so the frontend recurses over the ' +
            'response directly.\n\n' +
            'Any signed-in user may read it. RF-USR-03 gives every member of an area ' +
            "unrestricted sight of their colleagues' work, and who is in which area is the " +
            'most basic form of that.',
          responses: {
            200: jsonResponse('Every root area, with its subtree.', 'OrgChart'),
            401: UNAUTHORIZED,
          },
        },
      },
      '/api/areas/{id}': {
        get: {
          tags: ['areas'],
          summary: 'One area',
          parameters: [pathId('id', 'areas.id')],
          responses: {
            200: wrapped('The area.', 'area', 'Area'),
            400: errorResponse('The id is not a positive integer.', 'Invalid area id.'),
            401: UNAUTHORIZED,
            404: errorResponse('No such area.', 'Area not found.'),
          },
        },
        patch: {
          tags: ['areas'],
          summary: 'Rename an area or change its description',
          description:
            'Needs area.manage. Partial: keys absent from the body are left as they are.',
          parameters: [pathId('id', 'areas.id')],
          requestBody: jsonBody('UpdateAreaRequest'),
          responses: {
            200: wrapped('The updated area.', 'area', 'Area'),
            400: errorResponse('The id or the name is malformed.', 'Invalid area id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such area.', 'Area not found.'),
            409: errorResponse(
              'Another area already has that name.',
              'An area with that name already exists.',
            ),
          },
        },
        delete: {
          tags: ['areas'],
          summary: 'Delete an area',
          description:
            'Coordination only. An area with people, sub-areas, open stages, requests without a project or ' +
            'flow templates is refused. One that only has history is retired: `isActive` comes back false, ' +
            'it leaves the lists and the chart, and PATCH with `isActive: true` brings it back.',
          parameters: [pathId('id', 'areas.id')],
          responses: {
            200: wrapped('The deleted or retired area.', 'area', 'Area'),
            400: errorResponse('The id is not a positive integer.', 'Invalid area id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such area.', 'Area not found.'),
            409: errorResponse(
              'Something still uses it, named in the message.',
              'That area is still in use: 3 people, 1 open stages.',
            ),
          },
        },
      },
      '/api/areas/{id}/orgchart': {
        get: {
          tags: ['areas'],
          summary: 'The subtree rooted at one area',
          description:
            'The read RF-USR-04 is written in: an area lead or coordination consults the ' +
            'work of *todos los usuarios a su cargo*, and who that is is exactly this ' +
            'subtree. The area comes back as the single entry in `roots`, so the same ' +
            'component renders it either way.',
          parameters: [pathId('id', 'areas.id -- the root of the subtree')],
          responses: {
            200: jsonResponse('The area and everything under it.', 'OrgChart'),
            400: errorResponse('The id is not a positive integer.', 'Invalid area id.'),
            401: UNAUTHORIZED,
            404: errorResponse('No such area.', 'Area not found.'),
          },
        },
      },
      '/api/areas/{id}/members': {
        get: {
          tags: ['areas'],
          summary: "One area's roster",
          description: 'Leaders first, then alphabetical. Soft-deleted users are excluded.',
          parameters: [pathId('id', 'areas.id')],
          responses: {
            200: wrapped('The members of the area.', 'members', 'AreaMember', true),
            400: errorResponse('The id is not a positive integer.', 'Invalid area id.'),
            401: UNAUTHORIZED,
            404: errorResponse('No such area.', 'Area not found.'),
          },
        },
      },
      '/api/areas/{id}/parent': {
        put: {
          tags: ['areas'],
          summary: 'Hang this area under another one',
          description:
            'Needs area.manage. PUT and not POST: an area has at most one parent, so this replaces ' +
            'a single value rather than adding one more relation -- the child is the whole ' +
            'primary key of `area_hierarchy`.\n\n' +
            'A move that would close a cycle is refused with 409. The table constrains one ' +
            'hop; A under B under A is checked here, and this endpoint is the only write ' +
            'path that does it.',
          parameters: [pathId('id', 'areas.id -- the area being moved')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { parentAreaId: { type: 'integer', minimum: 1 } },
                  required: ['parentAreaId'],
                },
              },
            },
          },
          responses: {
            200: jsonResponse('The new parent link.', 'AreaParent'),
            400: errorResponse(
              'A malformed id, or an area named as its own parent.',
              'An area cannot be its own parent.',
            ),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Either area is missing.', 'Parent area not found.'),
            409: errorResponse(
              'The proposed parent is already below this area, so the move would close a ' +
                'cycle and the chart would have no root.',
              'That area is already below this one; the move would close a cycle.',
            ),
          },
        },
        delete: {
          tags: ['areas'],
          summary: 'Promote an area back to a root of the chart',
          description:
            'Needs area.manage. Not an error when the area was already a root: `changed` says ' +
            'which of the two happened.',
          parameters: [pathId('id', 'areas.id')],
          responses: {
            200: jsonResponse('The area, now parentless.', 'AreaParent'),
            400: errorResponse('The id is not a positive integer.', 'Invalid area id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such area.', 'Area not found.'),
          },
        },
      },
      '/api/areas/{id}/members/{userId}': {
        put: {
          tags: ['areas'],
          summary: 'Add a user to an area, or change whether they lead it',
          description:
            'Needs area.manage, and one route for both because they are one upsert -- the client ' +
            'should not have to know which of the two it is doing. Outside admin the caller leads ' +
            'the area or one above it, and one above it to change who leads. A user can be in several ' +
            'areas and lead only some of them, which is why leadership lives here rather ' +
            'than on `areas`.',
          parameters: [pathId('id', 'areas.id'), pathId('userId', 'users.id')],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { isAreaLeader: { type: 'boolean', default: false } },
                },
              },
            },
          },
          responses: {
            200: jsonResponse('The membership.', 'AreaMembership'),
            400: errorResponse(
              'A malformed id, or one that names no area or user.',
              'Invalid user id.',
            ),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
        delete: {
          tags: ['areas'],
          summary: 'Remove a user from an area',
          description:
            'Needs area.manage. This removes the membership, not the account -- and not ' +
            '`users.primary_area_id`, which is a separate column with a separate meaning.',
          parameters: [pathId('id', 'areas.id'), pathId('userId', 'users.id')],
          responses: {
            200: jsonResponse('The membership that was removed.', 'AreaMembership'),
            400: errorResponse('A malformed id.', 'Invalid user id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse(
              'That user was not a member of that area.',
              'That user is not a member of this area.',
            ),
          },
        },
      },

      '/api/contract-types': {
        get: {
          tags: ['contract-types'],
          summary: 'List every active contract scheme',
          description:
            'Readable by any signed-in user. `users.contract_type_id` is NOT NULL, so the ' +
            'form that creates an account has to name one of these -- and hard-coding the ' +
            'ids is not an option, because they come from a sequence and differ per ' +
            'database.',
          responses: {
            200: wrapped('Every scheme, by name.', 'contractTypes', 'ContractType', true),
            401: UNAUTHORIZED,
          },
        },
        post: {
          tags: ['contract-types'],
          summary: 'Create a contract scheme',
          description:
            'Admin only. No migration seeds the schemes; coordination enters them here. ' +
            'Its caps are entitlement rows, added afterwards (RF-AUS-04).',
          requestBody: jsonBody('ContractTypeRequest'),
          responses: {
            201: wrapped('The created scheme.', 'contractType', 'ContractType'),
            400: errorResponse(
              'The name is missing or longer than 200 characters.',
              'name is required.',
            ),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            409: errorResponse(
              'The name is taken.',
              'A contract type with that name already exists.',
            ),
          },
        },
      },
      '/api/roles': {
        get: {
          tags: ['roles'],
          summary: 'List every role',
          description:
            'Readable by any signed-in user: a form that assigns somebody a role has to ' +
            'list the roles, and hiding the list would mean the frontend hard-coding the ' +
            'four names this module exists to make editable.',
          responses: {
            200: wrapped('Every role, by name.', 'roles', 'Role', true),
            401: UNAUTHORIZED,
          },
        },
        post: {
          tags: ['roles'],
          summary: 'Create a role',
          description:
            'Admin only. RF-USR-02 names three levels and the migration seeded four rows; ' +
            'this is how the fifth arrives without a deploy.',
          requestBody: jsonBody('RoleRequest'),
          responses: {
            201: wrapped('The created role.', 'role', 'Role'),
            400: errorResponse(
              'The name is missing or longer than 50 characters.',
              'Role name is required (50 characters or fewer).',
            ),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            409: errorResponse(
              'The name is taken.',
              'A role with that name already exists.',
            ),
          },
        },
      },
      '/api/roles/permissions': {
        get: {
          tags: ['roles'],
          summary: 'The permission catalogue',
          description:
            'Every code that exists, whoever holds it. The seeded rows are the ' +
            'requirements made data -- `availability.read` and `absence.read_detail` are two ' +
            'of them precisely so RF-USR-10 cannot be collapsed into one.',
          responses: {
            200: wrapped('Every permission, by code.', 'permissions', 'Permission', true),
            401: UNAUTHORIZED,
          },
        },
        post: {
          tags: ['roles'],
          summary: 'Add a permission to the catalogue',
          description:
            'Admin only. The code must be dotted lowercase: requirePermission() compares ' +
            'these strings literally, so `Project Read` and `project.read` are two ' +
            'permissions that look like one to whoever grants them.',
          requestBody: jsonBody('PermissionRequest'),
          responses: {
            201: wrapped('The created permission.', 'permission', 'Permission'),
            400: errorResponse(
              'The code or label is missing, too long, or not dotted lowercase.',
              'Permission code must be dotted lowercase, e.g. project.write.',
            ),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            409: errorResponse(
              'The code is taken.',
              'A permission with that code already exists.',
            ),
          },
        },
      },
      '/api/roles/permissions/{permissionId}': {
        patch: {
          tags: ['roles'],
          summary: 'Edit a permission in the catalogue',
          description:
            'Admin only. Changing a `code` changes what every requirePermission() call in ' +
            'the source is comparing against, and nothing in the database knows about those ' +
            'call sites -- prefer adding a row to renaming one.',
          parameters: [pathId('permissionId', 'permissions.id')],
          requestBody: jsonBody('PermissionRequest'),
          responses: {
            200: wrapped('The updated permission.', 'permission', 'Permission'),
            400: errorResponse('A malformed id, code or label.', 'Invalid permission id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such permission.', 'Permission not found.'),
            409: errorResponse(
              'Another permission already has that code.',
              'A permission with that code already exists.',
            ),
          },
        },
        delete: {
          tags: ['roles'],
          summary: 'Remove a permission from the catalogue',
          description:
            'Admin only. Every grant of it is revoked by the cascade on `role_permissions`. ' +
            'Survivable in a way deleting a role is not: requirePermission() fails closed ' +
            'on a code nobody holds, so the worst outcome is a route that refuses everyone, ' +
            'which is visible immediately.',
          parameters: [pathId('permissionId', 'permissions.id')],
          responses: {
            200: wrapped('The deleted permission.', 'permission', 'Permission'),
            400: errorResponse('The id is not a positive integer.', 'Invalid permission id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such permission.', 'Permission not found.'),
          },
        },
      },
      '/api/roles/{id}': {
        get: {
          tags: ['roles'],
          summary: 'One role',
          parameters: [pathId('id', 'roles.id')],
          responses: {
            200: wrapped('The role.', 'role', 'Role'),
            400: errorResponse('The id is not a positive integer.', 'Invalid role id.'),
            401: UNAUTHORIZED,
            404: errorResponse('No such role.', 'Role not found.'),
          },
        },
        patch: {
          tags: ['roles'],
          summary: 'Rename a role or change its description',
          description:
            'Admin only, and renaming is heavier than it looks: requireRole() compares ' +
            '`roles.name`, and every token already issued carries the OLD name for up to ' +
            'seven days. A rename locks those holders out until they log in again.',
          parameters: [pathId('id', 'roles.id')],
          requestBody: jsonBody('RoleRequest'),
          responses: {
            200: wrapped('The updated role.', 'role', 'Role'),
            400: errorResponse('A malformed id or name.', 'Invalid role id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such role.', 'Role not found.'),
            409: errorResponse(
              'Another role already has that name.',
              'A role with that name already exists.',
            ),
          },
        },
        delete: {
          tags: ['roles'],
          summary: 'Delete a role',
          description:
            'Admin only, and refused while anyone still holds it. Its users are not ' +
            'reassigned automatically and cannot be: `users.role_id` is NOT NULL and there ' +
            'is no defensible default, so choosing one would silently grant or revoke ' +
            "access on somebody else's behalf.",
          parameters: [pathId('id', 'roles.id')],
          responses: {
            200: wrapped('The deleted role.', 'role', 'Role'),
            400: errorResponse('The id is not a positive integer.', 'Invalid role id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such role.', 'Role not found.'),
            409: errorResponse(
              'Live users still hold it. The count is in the message, because a bare 409 ' +
                'leaves the admin guessing how much reassigning there is to do.',
              'That role is still held by 3 users; reassign them first.',
            ),
          },
        },
      },
      '/api/roles/{id}/permissions': {
        get: {
          tags: ['roles'],
          summary: 'What one role may do',
          description:
            'Readable by any signed-in user on purpose. RF-USR-05 makes read and write ' +
            'independent permissions, and a user who cannot see why they were refused ' +
            'something has no way to ask for the right thing.',
          parameters: [pathId('id', 'roles.id')],
          responses: {
            200: wrapped(
              "The role's grants, by code.",
              'permissions',
              'Permission',
              true,
            ),
            400: errorResponse('The id is not a positive integer.', 'Invalid role id.'),
            401: UNAUTHORIZED,
            404: errorResponse('No such role.', 'Role not found.'),
          },
        },
        put: {
          tags: ['roles'],
          summary: "Replace a role's whole grant set",
          description:
            'Admin only. **This is where a role stops being a name and starts meaning ' +
            'something.** `worker` and `area_lead` are seeded with no grants at all, ' +
            "because which of them may do what is coordination's decision and not a " +
            "developer's (RF-USR-05). `admin` arrives with everything, so the model is " +
            'administrable from the first login rather than deadlocked.\n\n' +
            'One statement, not a delete followed by an insert: between those two the role ' +
            'holds nothing, and a request landing in that window is refused for a reason ' +
            'that has nothing to do with it.',
          parameters: [pathId('id', 'roles.id')],
          requestBody: jsonBody('SetRolePermissionsRequest'),
          responses: {
            200: wrapped('The grants the role now holds.', 'permissions', 'Permission', true),
            400: errorResponse(
              'Not an array, or one entry names no permission. The message says which code.',
              'Unknown permission code: project.delete.',
            ),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such role.', 'Role not found.'),
          },
        },
      },
      '/api/roles/{id}/permissions/{permissionId}': {
        post: {
          tags: ['roles'],
          summary: 'Grant one permission to a role',
          description:
            'Admin only. 201 when the grant is new, 200 when the role already held it -- ' +
            'both successes, distinguished for a UI that reports what it actually changed.',
          parameters: [pathId('id', 'roles.id'), pathId('permissionId', 'permissions.id')],
          responses: {
            200: jsonResponse('The role already held it.', 'RolePermissionGrant'),
            201: jsonResponse('The grant was created.', 'RolePermissionGrant'),
            400: errorResponse('A malformed id.', 'Invalid permission id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such role or permission.', 'Permission not found.'),
          },
        },
        delete: {
          tags: ['roles'],
          summary: 'Revoke one permission from a role',
          description:
            'Admin only. Takes effect on the next request, not on the next login: ' +
            'requirePermission() reads `role_permissions` per request precisely so a ' +
            'week-long token cannot keep granting something coordination has revoked.',
          parameters: [pathId('id', 'roles.id'), pathId('permissionId', 'permissions.id')],
          responses: {
            200: jsonResponse('The grant that was removed.', 'RolePermissionRevoke'),
            400: errorResponse('A malformed id.', 'Invalid permission id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse(
              'The role did not hold that permission.',
              'That role does not hold that permission.',
            ),
          },
        },
      },

      '/api/microsoft/callback': {
        get: {
          tags: ['microsoft'],
          summary: 'Where Microsoft sends the browser back',
          description:
            'Public: the caller is a browser arriving from login.microsoftonline.com with no ' +
            'session header. The credential is `state`, a ten-minute token this API minted ' +
            'for one user at POST /api/microsoft/connect. Trades `code` for tokens, stores ' +
            'the account, and **always answers with a 302** to FRONTEND_DOMAIN -- ' +
            '`?microsoft=connected` on success, `?microsoft=error&reason=<why>` otherwise ' +
            '(`state` for a bad state, `exchange` when Microsoft refused the code, or ' +
            "Microsoft's own error such as `access_denied`). Not meant to be called by hand.",
          security: [],
          parameters: [
            { name: 'code', in: 'query', schema: { type: 'string' }, description: 'The authorization code.' },
            { name: 'state', in: 'query', schema: { type: 'string' }, description: 'The state from the authorize URL.' },
            { name: 'error', in: 'query', schema: { type: 'string' }, description: "Microsoft's error code, when the sign-in failed or was declined." },
            { name: 'error_description', in: 'query', schema: { type: 'string' } },
          ],
          responses: {
            302: {
              description: 'Redirect to the frontend, with the outcome in the query string.',
              headers: { Location: { schema: { type: 'string', format: 'uri' } } },
            },
          },
        },
      },
      '/api/microsoft/connect': {
        post: {
          tags: ['microsoft'],
          summary: 'Start connecting a Microsoft account',
          description:
            'Needs spreadsheet.write. Returns the authorize URL to send the browser to. POST ' +
            'because it mints a state token bound to the caller; the sign-in must finish ' +
            'within ten minutes.',
          responses: {
            200: jsonResponse('Where to send the browser.', 'MicrosoftConnectUrl'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            503: errorResponse(
              'No app registration stored and none in .env; nothing to sign into.',
              'Microsoft sign-in is not configured: save the app registration in the settings screen, or set MS_CLIENT_ID and MS_CLIENT_SECRET in .env.',
            ),
          },
        },
      },
      '/api/microsoft/accounts': {
        get: {
          tags: ['microsoft'],
          summary: 'List connected accounts',
          description:
            "Needs spreadsheet.read. The caller's own live accounts; every live account for " +
            'an admin. Revoked accounts are not listed.',
          responses: {
            200: wrapped('Live accounts, newest first.', 'accounts', 'MicrosoftAccount', true),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
      },
      '/api/microsoft/accounts/{id}': {
        delete: {
          tags: ['microsoft'],
          summary: 'Revoke a connected account',
          description:
            'Needs spreadsheet.write, and the account must be the caller\'s unless they are ' +
            'admin. The row stays, marked revoked, so the books that used it still say ' +
            'which account to reconnect. Microsoft is not told: the person removes the ' +
            'consent from their own account settings if they want it gone there too.',
          parameters: [pathId('id', 'microsoft_accounts.id')],
          responses: {
            200: wrapped('The account, now revoked.', 'account', 'MicrosoftAccount'),
            400: errorResponse('A malformed id.', 'Invalid account id.'),
            401: UNAUTHORIZED,
            403: errorResponse(
              'Missing permission, or somebody else\'s account.',
              'That Microsoft account was connected by someone else.',
            ),
            404: errorResponse('Unknown, or already revoked.', 'Microsoft account not found.'),
          },
        },
      },

      '/api/microsoft/app': {
        get: {
          tags: ['microsoft'],
          summary: 'The app registration in force',
          description:
            'Admin only. What the sign-in uses -- the microsoft_app row when one is stored, ' +
            'else MS_* from .env -- and the redirect URI the Azure registration has to list. ' +
            'Never the secret.',
          responses: {
            200: wrapped('The registration, secret withheld.', 'app', 'MicrosoftApp'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
        put: {
          tags: ['microsoft'],
          summary: 'Save the app registration',
          description:
            'Admin only. Creates or replaces the one microsoft_app row; the secret is sealed ' +
            'under MS_TOKEN_KEY and may be omitted once one is stored. Takes effect on the ' +
            'next sign-in or refresh -- nothing restarts. The registration itself is made ' +
            'in the Entra portal; this stores its three values.',
          requestBody: jsonBody('SetMicrosoftAppRequest'),
          responses: {
            200: wrapped('The registration now in force.', 'app', 'MicrosoftApp'),
            400: errorResponse(
              'clientId missing or too long, a malformed tenantId, or no secret on first save.',
              'clientSecret is required the first time.',
            ),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
        delete: {
          tags: ['microsoft'],
          summary: 'Forget the stored app registration',
          description:
            'Admin only. Removes the row; MS_* in .env applies again if set, otherwise the ' +
            'sign-in answers 503 until a registration is saved. Connected accounts keep ' +
            'their grants.',
          responses: {
            200: wrapped('The registration now in force, if any.', 'app', 'MicrosoftApp'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Nothing was stored.', 'No app registration is stored.'),
          },
        },
      },

      '/api/spreadsheets': {
        get: {
          tags: ['spreadsheets'],
          summary: 'List registered workbooks',
          description:
            'Needs spreadsheet.read. Every live registration, whoever made it: the registry ' +
            'is shared work. Each row says whether its account has been revoked.',
          responses: {
            200: wrapped('Registered workbooks, newest first.', 'sheets', 'Sheet', true),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
        post: {
          tags: ['spreadsheets'],
          summary: 'Register a workbook table',
          description:
            'Needs spreadsheet.write, and an account the caller may use. Takes the ids ' +
            '`resolve` returned and inserts -- **Microsoft is not consulted**, so the ' +
            'registry works during an outage and a made-up id fails on first read rather ' +
            'than here. The row is registered but unmapped: `schemaVersionId` is null and ' +
            '`columnMap` empty until the mapping iteration.',
          requestBody: jsonBody('RegisterSheetRequest'),
          responses: {
            201: wrapped('The registration.', 'sheet', 'Sheet'),
            400: errorResponse(
              'A missing or over-long field, a non-https webUrl, or a malformed accountId.',
              'name is required (300 characters or fewer).',
            ),
            401: UNAUTHORIZED,
            403: errorResponse(
              'Missing permission, or an account somebody else connected.',
              'That Microsoft account was connected by someone else.',
            ),
            404: errorResponse('The account is unknown or revoked.', 'Microsoft account not found.'),
            409: errorResponse(
              'That drive/item/table is already registered (uq_sheets_item).',
              'That table is already registered.',
            ),
          },
        },
      },
      '/api/spreadsheets/resolve': {
        get: {
          tags: ['spreadsheets'],
          summary: 'Resolve a pasted link into ids and tables',
          description:
            'Needs spreadsheet.read and an account the caller may use. The one read that ' +
            'talks to Microsoft before anything is registered: turns any OneDrive or ' +
            'SharePoint share link into the drive/item pair and lists the tables and ' +
            'worksheets in the book. Refreshes the account\'s token on the way; if Microsoft ' +
            'says the grant is gone, the account is marked revoked and the answer is 409.',
          parameters: [
            { name: 'accountId', in: 'query', required: true, schema: { type: 'integer', minimum: 1 } },
            { name: 'url', in: 'query', required: true, schema: { type: 'string', format: 'uri' }, description: 'An https link to the workbook.' },
          ],
          responses: {
            200: jsonResponse('What the link points at.', 'ResolvedWorkbook'),
            400: errorResponse('Not an https URL, or a malformed accountId.', 'url must be an https link to the workbook.'),
            401: UNAUTHORIZED,
            403: errorResponse(
              "Missing permission, somebody else's account, or the account cannot open the file.",
              'The Microsoft account cannot open that workbook.',
            ),
            404: errorResponse('Unknown account, or the link resolves to nothing the account can see.', 'Workbook or table not found in Microsoft 365.'),
            409: errorResponse('The account must be reconnected.', 'Microsoft access to this account was revoked; connect it again.'),
            502: errorResponse('Microsoft Graph failed or is throttling.', 'Microsoft Graph is throttling; retry in 30s.'),
          },
        },
      },
      '/api/spreadsheets/{id}': {
        get: {
          tags: ['spreadsheets'],
          summary: 'One registered workbook',
          description: 'Needs spreadsheet.read.',
          parameters: [pathId('id', 'sheets.id')],
          responses: {
            200: wrapped('The registration.', 'sheet', 'Sheet'),
            400: errorResponse('A malformed id.', 'Invalid spreadsheet id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No live registration with that id.', 'Spreadsheet not found.'),
          },
        },
        delete: {
          tags: ['spreadsheets'],
          summary: 'Remove a registration',
          description:
            'Needs spreadsheet.write. Soft delete; the account behind it stays connected, ' +
            'and the same table can be registered again afterwards.',
          parameters: [pathId('id', 'sheets.id')],
          responses: {
            200: wrapped('The registration as it was.', 'sheet', 'Sheet'),
            400: errorResponse('A malformed id.', 'Invalid spreadsheet id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No live registration with that id.', 'Spreadsheet not found.'),
          },
        },
      },
      '/api/spreadsheets/{id}/preview': {
        get: {
          tags: ['spreadsheets'],
          summary: 'Read the header row and a sample of the data live',
          description:
            'Needs spreadsheet.read and, since it reads as the account, the account must be ' +
            'the caller\'s or the caller must be admin. The header row of the table, or ' +
            'the first row of the worksheet\'s used range, plus up to five rows under it, ' +
            'straight from Microsoft 365 -- so a person can see they registered the right ' +
            'thing, and so the mapping iteration has something to map.',
          parameters: [pathId('id', 'sheets.id')],
          responses: {
            200: jsonResponse('The header row and up to five rows of data.', 'SheetPreview'),
            400: errorResponse('A malformed id.', 'Invalid spreadsheet id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse(
              'No such registration, or the table is gone from the workbook.',
              'That table or worksheet no longer exists in the workbook.',
            ),
            409: errorResponse('The account must be reconnected.', 'Microsoft access to this account was revoked; connect it again.'),
            502: errorResponse('Microsoft Graph failed or is throttling.', 'Microsoft Graph failed: ...'),
          },
        },
      },
      
      '/api/requests': {
        get: {
          tags: ['requests'],
          summary: 'The inbox',
          description:
            'Needs request.read. RF-SOL-04: ordered and filterable, so nobody has to read ' +
            'email, Excel, Teams and WhatsApp to find their work. RF-SOL-05 is the filters.',
          parameters: [
            { name: 'q', in: 'query', required: false, schema: { type: 'string' }, description: 'Title fragment, or folio prefix.' },
            {
              name: 'areaId',
              in: 'query',
              required: false,
              schema: { oneOf: [{ type: 'integer', minimum: 1 }, { type: 'string', enum: ['none'] }] },
              description:
                'An area matches what was routed to it by hand and what has it in the first ' +
                'phase of its flow. `none` asks for the requests with no area and no flow -- ' +
                'what an import leaves behind, since imported rows are routed from here.',
            },
            { name: 'statusId', in: 'query', required: false, schema: { type: 'integer', minimum: 1 } },
            { name: 'assigneeId', in: 'query', required: false, schema: { type: 'integer', minimum: 1 } },
            { name: 'schemaId', in: 'query', required: false, schema: { type: 'integer', minimum: 1 } },
            { name: 'sheetId', in: 'query', required: false, schema: { type: 'integer', minimum: 1 } },
            { name: 'requester', in: 'query', required: false, schema: { type: 'string' }, description: 'Exact match, case-insensitive.' },
            {
              name: 'converted',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['true', 'false'] },
              description: 'Omitted: everything. `false`: still unconverted, which is the working inbox.',
            },
            { name: 'duplicates', in: 'query', required: false, schema: { type: 'string', enum: ['true', 'false'] }, description: '`true`: only rows flagged as a probable correction.' },
            { name: 'routed', in: 'query', required: false, schema: { type: 'string', enum: ['true', 'false'] }, description: '`true`: some area already has it, by its flow or by an assigned area. `false`: nobody has it yet, which is what the inbox triages.' },
            { name: 'source', in: 'query', required: false, schema: { type: 'string', enum: ['manual', 'form', 'email', 'sheet'] } },
            { name: 'sort', in: 'query', required: false, schema: { type: 'string', enum: ['priority', 'created'], default: 'priority' } },
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
            { name: 'offset', in: 'query', required: false, schema: { type: 'integer', minimum: 0, default: 0 } },
          ],
          responses: {
            200: {
              description: 'The page of requests, and how many match the filters in total.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      requests: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/RequestListItem' },
                      },
                      total: {
                        type: 'integer',
                        description:
                          'Every request matching the filters, not just this page: an inbox has ' +
                          'to be able to say how much is left to look at.',
                      },
                      limit: { type: 'integer' },
                      offset: { type: 'integer' },
                    },
                    required: ['requests', 'total', 'limit', 'offset'],
                  },
                },
              },
            },
            400: errorResponse('A bad filter.', 'limit must be between 1 and 200.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
        post: {
          tags: ['requests'],
          summary: 'Capture a request',
          description:
            'Needs request.write. RF-SOL-08: what arrives by email is registered here, so one ' +
            'channel holds everything. The folio comes from a sequence.',
          requestBody: jsonBody('CreateRequestRequest'),
          responses: {
            201: wrapped('The request.', 'request', 'Request'),
            400: errorResponse('A bad payload, or a value that will not coerce.', '"Tiraje" is not a number.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such format or version.', 'That format has no published version.'),
          },
        },
      },
      '/api/requests/{id}': {
        get: {
          tags: ['requests'],
          summary: 'One request, with its format and its raw row',
          parameters: [pathId('id', 'requests.id')],
          responses: {
            200: wrapped('The request.', 'request', 'Request'),
            400: errorResponse('The id is not a positive integer.', 'Invalid request id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such request.', 'Request not found.'),
          },
        },
        patch: {
          tags: ['requests'],
          summary: 'Edit a request',
          parameters: [pathId('id', 'requests.id')],
          requestBody: jsonBody('UpdateRequestRequest'),
          responses: {
            200: wrapped('The request.', 'request', 'Request'),
            400: errorResponse('Nothing valid to update, or a bad value.', 'Nothing to update.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such request.', 'Request not found.'),
            409: errorResponse('It already belongs to a project.', 'That request already belongs to a project; edit the project instead.'),
          },
        },
        delete: {
          tags: ['requests'],
          summary: 'Soft-delete a request',
          description: 'Refused once it belongs to a project: the project would lose what it answers.',
          parameters: [pathId('id', 'requests.id')],
          responses: {
            200: wrapped('The deleted request.', 'request', 'Request'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such request.', 'Request not found.'),
            409: errorResponse('It belongs to a project.', 'That request belongs to a project; it cannot be deleted.'),
          },
        },
      },
      '/api/forms/{token}': {
        get: {
          tags: ['forms'],
          summary: 'Open a public form',
          description: 'No session: the token is the credential. The format name and its fields.',
          security: [],
          parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            200: {
              description: 'The form.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      form: {
                        type: 'object',
                        properties: { name: { type: 'string' }, fields: { type: 'object' } },
                      },
                    },
                  },
                },
              },
            },
            404: errorResponse('The link does not work.', 'This form does not exist or is closed.'),
          },
        },
        post: {
          tags: ['forms'],
          summary: 'Answer a public form',
          description:
            'No session. Captured as a request with source `form`, written as the link creator. ' +
            '`document` fields come after, through /files with the returned `uploadKey` (valid one ' +
            'hour). Thirty answers per address per hour.',
          security: [],
          parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { title: { type: 'string' }, requester: { type: 'string' }, data: { type: 'object' } },
                  required: ['title', 'requester'],
                },
              },
            },
          },
          responses: {
            201: {
              description: 'The folio and the key for its files.',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { folio: { type: 'string' }, uploadKey: { type: 'string' } } },
                },
              },
            },
            400: errorResponse('A bad answer.', '"Entrega" has "Fax", which is not one of its choices.'),
            404: errorResponse('The link does not work.', 'This form does not exist or is closed.'),
            429: errorResponse('Too many answers from one address.', 'Too many answers from this address; try again in an hour.'),
          },
        },
      },
      '/api/forms/{token}/files': {
        post: {
          tags: ['forms'],
          summary: 'Attach a file to a just-submitted answer',
          description: 'No session. The raw body is the file; it becomes the value of `field`, a `document` field.',
          security: [],
          parameters: [
            { name: 'token', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'key', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'field', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'name', in: 'query', required: true, schema: { type: 'string' } },
          ],
          requestBody: { required: true, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } },
          responses: {
            201: { description: 'Attached.' },
            400: errorResponse('Not a document field of the format.', 'field must name a document field of this request\'s format.'),
            403: errorResponse('The key is forged, expired or for another link.', 'This upload key is not valid.'),
            404: errorResponse('The link does not work.', 'This form does not exist or is closed.'),
          },
        },
      },
      '/api/forms/{token}/finish': {
        post: {
          tags: ['forms'],
          summary: 'Finish an answer and write its row to the workbook',
          description: 'No session. Appends the row now (RF-MIG-01); a failure is logged and retried by the form-write-back job.',
          security: [],
          parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } } },
          },
          responses: {
            200: { description: 'Done.' },
            403: errorResponse('The key is forged, expired or for another link.', 'This upload key is not valid.'),
            404: errorResponse('The link does not work.', 'This form does not exist or is closed.'),
          },
        },
      },
      '/api/schemas/{id}/links': {
        get: {
          tags: ['schemas'],
          summary: 'The public links of a format',
          description: 'Needs schema.manage. Only links not revoked.',
          parameters: [pathId('id', 'schemas.id')],
          responses: {
            200: {
              description: 'The links.',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { links: { type: 'array', items: { $ref: '#/components/schemas/FormLink' } } } },
                },
              },
            },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
        post: {
          tags: ['schemas'],
          summary: 'Open a public link to a format',
          description:
            'Needs schema.manage. With `sheetId`, answers are captured under the mapped version of ' +
            'that workbook and appended to it; the workbook must be mapped to this format.',
          parameters: [pathId('id', 'schemas.id')],
          requestBody: {
            content: { 'application/json': { schema: { type: 'object', properties: { sheetId: { type: ['integer', 'null'] } } } } },
          },
          responses: {
            201: wrapped('The link, with its token.', 'link', 'FormLink'),
            400: errorResponse('A workbook unmapped or mapped to another format.', 'That workbook is mapped to another format.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such format or workbook.', 'Schema not found.'),
          },
        },
      },
      '/api/schemas/{id}/links/{linkId}': {
        delete: {
          tags: ['schemas'],
          summary: 'Revoke a public link',
          description: 'Needs schema.manage. The link answers 404 from then on; its requests stay.',
          parameters: [pathId('id', 'schemas.id'), pathId('linkId', 'form_links.id')],
          responses: {
            200: wrapped('The revoked link.', 'link', 'FormLink'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Not a link of this format, or already revoked.', 'Link not found.'),
          },
        },
      },
      '/api/requests/{id}/files': {
        post: {
          tags: ['requests'],
          summary: 'Attach a file to a document field of a request',
          description: 'Needs request.write. The raw body is the file, stored in the folder of the request.',
          parameters: [
            pathId('id', 'requests.id'),
            { name: 'field', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'name', in: 'query', required: true, schema: { type: 'string' } },
          ],
          requestBody: { required: true, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } },
          responses: {
            201: wrapped('The request.', 'request', 'Request'),
            400: errorResponse('Not a document field of the format.', 'field must name a document field of this request\'s format.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such request.', 'Request not found.'),
          },
        },
      },
      '/api/requests/{id}/status': {
        put: {
          tags: ['requests'],
          summary: 'Move a request through the catalogue',
          description:
            'Needs request.write. `status_since` moves in the same statement; the change is ' +
            'recorded as `status_changed`. A `rechazada` here is how a request that will not be ' +
            'done stops sitting in the inbox without being deleted.',
          parameters: [pathId('id', 'requests.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { statusId: { type: 'integer', minimum: 1 } },
                  required: ['statusId'],
                },
              },
            },
          },
          responses: {
            200: wrapped('The request.', 'request', 'Request'),
            400: errorResponse('An unusable status.', 'That status belongs to another area.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such request.', 'Request not found.'),
          },
        },
      },
      '/api/requests/{id}/convert': {
        post: {
          tags: ['requests'],
          summary: 'Turn the request into a project',
          description:
            'Needs request.write and project.write. RF-PRY-01: one project may answer several ' +
            'requests, and the link is kept. The requester and the format version travel, and ' +
            'every captured value becomes a project field value keyed by its field code, so ' +
            'the print order and the billing read it without re-capture (RF-FLW-06). The ' +
            'linking happens in the same statement as the project, so a request that somebody ' +
            'else converted first fails the whole call. The project takes the flow of the first ' +
            'request that has one: the same phases, each stage with its first attempt and the ' +
            'first phase active. Sending `stages` for a request with a flow is refused.',
          parameters: [pathId('id', 'requests.id')],
          requestBody: jsonBody('ConvertRequestRequest'),
          responses: {
            201: {
              description: 'The project, and any values two requests disagreed on.',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ConvertResponse' } } },
            },
            400: errorResponse('A bad payload or an unknown request in the list.', 'Request 7 does not exist.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such request.', 'Request not found.'),
            409: errorResponse('Already converted.', 'That request already belongs to a project.'),
          },
        },
      },
      '/api/requests/{id}/flow': {
        put: {
          tags: ['requests'],
          summary: 'Route the request by giving it a flow',
          description:
            'Needs request.write. DATAMODEL 2.5: `workflowId` copies a template\'s latest ' +
            'version, `phases` is a flow designed for this request; either replaces what it had. ' +
            'The request then sits in the inbox of every area in the first phase, and ' +
            'converting hands the same phases to the project.',
          parameters: [pathId('id', 'requests.id')],
          requestBody: jsonBody('SetRequestFlowRequest'),
          responses: {
            200: wrapped('The request with its flow.', 'request', 'Request'),
            400: errorResponse('Neither or both, or a bad flow.', 'Send either workflowId, to copy a template, or phases.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such request or template.', 'Workflow not found.'),
            409: errorResponse(
              'Converted already, or the template is inactive.',
              'That request is already a project; its flow belongs to it now.',
            ),
          },
        },
        delete: {
          tags: ['requests'],
          summary: 'Take the request\'s flow away',
          description: 'Needs request.write. It goes back to unrouted unless it has an area.',
          parameters: [pathId('id', 'requests.id')],
          responses: {
            200: wrapped('The request without a flow.', 'request', 'Request'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such request.', 'Request not found.'),
            409: errorResponse('Converted already.', 'That request is already a project; its flow belongs to it now.'),
          },
        },
      },

      '/api/projects': {
        get: {
          tags: ['projects'],
          summary: 'The board',
          description: 'Needs project.read. Defaults to the open projects, most urgent first.',
          parameters: [
            { name: 'q', in: 'query', required: false, schema: { type: 'string' }, description: 'Title fragment, or key prefix.' },
            { name: 'state', in: 'query', required: false, schema: { type: 'string', enum: ['open', 'closed', 'archived', 'all'], default: 'open' } },
            { name: 'statusId', in: 'query', required: false, schema: { type: 'integer', minimum: 1 } },
            { name: 'areaId', in: 'query', required: false, schema: { type: 'integer', minimum: 1 }, description: 'Projects with a stage in that area.' },
            { name: 'assignedTo', in: 'query', required: false, schema: { type: 'integer', minimum: 1 }, description: 'Projects with a stage assigned to that person.' },
            { name: 'requester', in: 'query', required: false, schema: { type: 'string' }, description: 'Exact match, case-insensitive.' },
            { name: 'hasCost', in: 'query', required: false, schema: { type: 'string', enum: ['true', 'false'] }, description: 'RF-PRY-07.' },
            { name: 'carriedOver', in: 'query', required: false, schema: { type: 'string', enum: ['true', 'false'] }, description: 'RF-PRY-08.' },
            { name: 'mine', in: 'query', required: false, schema: { type: 'string', enum: ['true', 'false'] }, description: '`true`: only what the caller has a part in -- a project they created or one where a stage is assigned to them. Every row carries `mineCreated` and `mineResponsible` either way.' },
            { name: 'fieldKey', in: 'query', required: false, schema: { type: 'string' }, description: 'RF-IMP-08: look a project up by a value a stage produced.' },
            { name: 'fieldValue', in: 'query', required: false, schema: { type: 'string' }, description: 'Exact value; needs fieldKey.' },
            { name: 'sort', in: 'query', required: false, schema: { type: 'string', enum: ['priority', 'due'], default: 'priority' } },
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
            { name: 'offset', in: 'query', required: false, schema: { type: 'integer', minimum: 0, default: 0 } },
          ],
          responses: {
            200: wrapped('The projects.', 'projects', 'ProjectListItem', true),
            400: errorResponse('A bad filter.', 'state must be one of: open, closed, archived, all.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
        post: {
          tags: ['projects'],
          summary: 'Create a project, with its first stages and values',
          description:
            'Needs project.write. Everything happens in one statement: the project, the ' +
            'requests it converts, its field values and its stages. A request that already ' +
            'belongs to a project makes the whole call fail.',
          requestBody: jsonBody('CreateProjectRequest'),
          responses: {
            201: wrapped('The project.', 'project', 'Project'),
            400: errorResponse('A bad payload or an unknown reference.', 'title is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            409: errorResponse('The key is taken, or a request is already converted.', 'A project with that key already exists.'),
          },
        },
      },
      '/api/projects/{id}': {
        get: {
          tags: ['projects'],
          summary: 'One project with its stages, values and requests',
          parameters: [pathId('id', 'projects.id')],
          responses: {
            200: wrapped('The project.', 'project', 'Project'),
            400: errorResponse('The id is not a positive integer.', 'Invalid project id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
          },
        },
        patch: {
          tags: ['projects'],
          summary: 'Edit a project',
          parameters: [pathId('id', 'projects.id')],
          requestBody: jsonBody('UpdateProjectRequest'),
          responses: {
            200: wrapped('The project after the change.', 'project', 'Project'),
            400: errorResponse('Nothing valid to update.', 'Nothing to update.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
            409: errorResponse('The key is taken.', 'A project with that key already exists.'),
          },
        },
        delete: {
          tags: ['projects'],
          summary: 'Soft-delete a project',
          description:
            'Its requests go back to the inbox, its open stages and print orders are cancelled, and its ' +
            'folders, files and finance records are marked deleted with it.',
          parameters: [pathId('id', 'projects.id')],
          responses: {
            200: wrapped('The deleted project.', 'project', 'Project'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
          },
        },
      },
      '/api/projects/{id}/status': {
        put: {
          tags: ['projects'],
          summary: 'Move the visible status',
          description:
            'Needs project.write. `status_since` moves in the same statement, and the change ' +
            'is recorded as `status_changed` in the trail rather than in a table of its own. ' +
            'The status must be global or belong to an area with a stage in this project.',
          parameters: [pathId('id', 'projects.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { statusId: { type: 'integer', minimum: 1 } },
                  required: ['statusId'],
                },
              },
            },
          },
          responses: {
            200: wrapped('The project.', 'project', 'Project'),
            400: errorResponse('An unusable status.', 'That status belongs to an area with no stage in this project.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
          },
        },
      },
      '/api/projects/{id}/close': {
        post: {
          tags: ['projects'],
          summary: 'Close a project',
          description:
            'Needs project.write. Refused while a stage is still active or waiting on a third ' +
            "party -- RF-EST-05's question about what is pending, in the cheapest form it has. " +
            'Missing finance records never refuse it (RF-FIN-08): they come back as `financeGaps`, ' +
            'and finance is notified unless the only gap is `no_finance_records`.',
          parameters: [pathId('id', 'projects.id')],
          responses: {
            200: { description: '`{ project, financeGaps }`: the closed project and its finance flags.' },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
            409: errorResponse('A stage is still open, or it is already closed.', 'Project is already closed.'),
          },
        },
      },
      '/api/projects/{id}/archive': {
        post: {
          tags: ['projects'],
          summary: 'Archive a project',
          description: 'A different act from closing: finished work versus out of the way.',
          parameters: [pathId('id', 'projects.id')],
          responses: {
            200: wrapped('The archived project.', 'project', 'Project'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
            409: errorResponse('Already archived.', 'Project is already archived.'),
          },
        },
      },
      '/api/projects/{id}/requests': {
        post: {
          tags: ['projects'],
          summary: 'Link more requests to the project',
          description: 'Needs project.write and request.write. RF-PRY-01: one project may answer several requests.',
          parameters: [pathId('id', 'projects.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { requestIds: { type: 'array', items: { type: 'integer' } } },
                  required: ['requestIds'],
                },
              },
            },
          },
          responses: {
            200: wrapped('The project with its requests.', 'project', 'Project'),
            400: errorResponse('An empty list.', 'requestIds must not be empty.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
            409: errorResponse('One is already converted.', 'One of those requests does not exist or already has a project.'),
          },
        },
      },
      '/api/projects/{id}/finance-request': {
        post: {
          tags: ['projects'],
          summary: 'Mark that the project needs a quote or an invoice',
          description:
            'Needs `finance.request` and nothing else -- deliberately not `project.write`, which ' +
            'would also allow stages, sign-offs and closing (RF-USR-05 separates reading from ' +
            'writing). The finance role holds `project.read` and this, so it can see the whole ' +
            'board and ask, without editing the work.',
          parameters: [pathId('id', 'projects.id')],
          requestBody: jsonBody('FinanceRequestRequest'),
          responses: {
            200: wrapped('What was recorded.', 'request', 'FinanceRequestResponse'),
            400: errorResponse('An unknown kind.', 'kind must be one of: quote, invoice.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
          },
        },
      },
      '/api/projects/{id}/folder': {
        get: {
          tags: ['projects'],
          summary: "The project's folder, created on first use",
          description:
            'Every project gets a folder named by its key, and each area with a stage in the ' +
            'project gets write access to it (RF-ARC-01, RF-ARC-02). Folder access is checked as ' +
            'in /api/documents, so a project reader outside those areas gets a 404.',
          parameters: [pathId('id', 'projects.id')],
          responses: {
            200: wrapped('The folder.', 'folder', 'FolderDetail'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Folder not found.'),
          },
        },
      },
      '/api/projects/{id}/stages': {
        get: {
          tags: ['projects'],
          summary: 'The stages of a project, every attempt',
          parameters: [pathId('id', 'projects.id')],
          responses: {
            200: wrapped('The stages.', 'stages', 'ProjectStage', true),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
          },
        },
        post: {
          tags: ['projects'],
          summary: 'Add a stage by hand',
          description:
            'Needs project.write. Adds the stage at the end of phase `seq`, creating the phase ' +
            'when the project has none there. The same area and seq again is another stage in ' +
            'that phase; a rerun only comes from a rejected sign-off.',
          parameters: [pathId('id', 'projects.id')],
          requestBody: jsonBody('CreateStageRequest'),
          responses: {
            201: wrapped('The stage.', 'stage', 'ProjectStage'),
            400: errorResponse('A bad payload or an unknown area.', 'A stage is completed by an approval, not created done.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
          },
        },
      },
      '/api/projects/{id}/stages/{stageId}': {
        patch: {
          tags: ['projects'],
          summary: 'Start, block, unblock or cancel a stage, or edit its definition',
          description:
            'Needs project.write. `waiting_external` needs a `blockedReason` (RF-FLW-07) and ' +
            'leaving it clears the reason. `done` is not reachable here. Title, keys, notes ' +
            'and days edit the definition that every attempt shares.',
          parameters: [pathId('id', 'projects.id'), pathId('stageId', 'project_stages.id')],
          requestBody: jsonBody('UpdateStageRequest'),
          responses: {
            200: wrapped('The stage.', 'stage', 'ProjectStage'),
            400: errorResponse('An illegal transition or a missing reason.', 'blockedReason is required when a stage waits on a third party.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('The stage is gone, or belongs to another project.', 'Stage not found for that project.'),
            409: errorResponse('A finished stage cannot change status.', 'A done stage cannot change status; it reruns instead.'),
          },
        },
      },
      '/api/projects/{id}/stages/{stageId}/approvals': {
        post: {
          tags: ['projects'],
          summary: 'Record a visto bueno on the stage',
          description:
            'Needs project.write, and that is the whole policy: RF-FLW-03 asks for the ' +
            'decision to be recorded with its author, not for a second authorisation model. ' +
            'The approver is the session. `approved` completes the stage; `rejected` completes ' +
            'it and opens the same stage again at attempt + 1, so the returned work stays ' +
            'visible. An approval that leaves nothing pending, active or waiting in the ' +
            'stage\'s phase starts the next phase: its pending stages become active and come ' +
            'back in `opened` (RF-FLW-04).',
          parameters: [pathId('id', 'projects.id'), pathId('stageId', 'project_stages.id')],
          requestBody: jsonBody('ApprovalRequest'),
          responses: {
            201: {
              description:
                'The approval, the stage it closed, any attempt it reopened and any stage of the ' +
                'next phase it opened.',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ApprovalResponse' } } },
            },
            400: errorResponse('A bad decision or unknown evidence file.', 'decision must be "approved" or "rejected".'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('The stage is gone, or belongs to another project.', 'Stage not found for that project.'),
            409: errorResponse(
              'The stage is not open, or it owes a value it declared as an output.',
              'This stage owes a value it has not captured: numero_orden. Write it before signing off.',
            ),
          },
        },
      },
      '/api/projects/{id}/field-values': {
        get: {
          tags: ['projects'],
          summary: 'The values this project carries',
          parameters: [pathId('id', 'projects.id')],
          responses: {
            200: wrapped('The values.', 'fieldValues', 'ProjectFieldValue', true),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
          },
        },
      },
      '/api/projects/{id}/field-values/{key}': {
        put: {
          tags: ['projects'],
          summary: 'Write a value another stage will read',
          description:
            'Needs project.write. RF-FLW-06: the order number diseño generates appears in the ' +
            "print shop's billing without re-capture. One row per key; a correction is an " +
            'update and the provenance moves with it.',
          parameters: [
            pathId('id', 'projects.id'),
            { name: 'key', in: 'path', required: true, schema: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,99}$' } },
          ],
          requestBody: jsonBody('SetFieldValueRequest'),
          responses: {
            200: wrapped('The value.', 'fieldValue', 'ProjectFieldValue'),
            400: errorResponse('A bad key, an empty value or a stage of another project.', 'producedByStageId must be a stage of this project.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
          },
        },
        delete: {
          tags: ['projects'],
          summary: 'Remove a value',
          parameters: [
            pathId('id', 'projects.id'),
            { name: 'key', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            200: wrapped('The removed value.', 'fieldValue', 'ProjectFieldValue'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project, or no value under that key.', 'That project has no value under that key.'),
          },
        },
      },

      '/api/spreadsheets/{id}/mapping': {
        put: {
          tags: ['spreadsheets'],
          summary: 'Map the book onto a format',
          description:
            'Needs spreadsheet.write. RF-MIG-02: coordination says which format the rows become ' +
            'and which column feeds each field, without touching code. Saving checks the map ' +
            'against that version\'s fields and, when `headers` is sent, against the sheet ' +
            'itself.',
          parameters: [pathId('id', 'sheets.id')],
          requestBody: jsonBody('SetMappingRequest'),
          responses: {
            200: wrapped('The book, now mapped.', 'sheet', 'Sheet'),
            400: errorResponse(
              'Every problem with the map, in one message.',
              'field "tiraje" names the column "Cantidad", which the sheet does not have.',
            ),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such book or version.', 'Spreadsheet not found.'),
          },
        },
        delete: {
          tags: ['spreadsheets'],
          summary: 'Unmap the book',
          description:
            'Back to registered-but-unmapped. What was already imported keeps its own capture, ' +
            'so this does not rewrite history.',
          parameters: [pathId('id', 'sheets.id')],
          responses: {
            200: wrapped('The book, unmapped.', 'sheet', 'Sheet'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such book.', 'Spreadsheet not found.'),
          },
        },
      },
      '/api/spreadsheets/{id}/mapping/preview': {
        post: {
          tags: ['spreadsheets'],
          summary: 'The first rows as the map would read them',
          description:
            'Needs spreadsheet.read, and writes nothing. Send an unsaved `columnMap` to try one ' +
            'before committing: the questions a mapping answers are about the data, so the only ' +
            'honest way to judge it is to see the rows transformed. Reads the book live.',
          parameters: [pathId('id', 'sheets.id')],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    columnMap: { $ref: '#/components/schemas/ColumnMap' },
                    schemaVersionId: { type: 'integer', description: 'Omitted: the one the book is mapped to.' },
                  },
                },
              },
            },
          },
          responses: {
            200: {
              description: 'The headers and the sample rows, transformed.',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/MappingPreview' } } },
            },
            400: errorResponse('A map that will not validate.', '"title" is required: a request needs one.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such book, or the worksheet is gone.', 'Spreadsheet not found.'),
            409: errorResponse(
              'Nothing mapped and no version offered, or the account needs reconnecting.',
              'That book has no format yet: send schemaVersionId to try one.',
            ),
            502: errorResponse('Microsoft refused or is unreachable.', 'Microsoft Graph is unavailable.'),
          },
        },
      },
      '/api/spreadsheets/{id}/sync': {
        put: {
          tags: ['spreadsheets'],
          summary: 'Set or clear the auto-sync interval',
          description:
            'Needs spreadsheet.write. Stores how often the scheduler should import new rows ' +
            'from this book. `null` disables auto-sync (manual only). The minimum is 15 minutes.',
          parameters: [pathId('id', 'sheets.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    intervalMinutes: {
                      type: 'integer',
                      nullable: true,
                      minimum: 15,
                      description: 'Minutes between automatic imports, or null for manual only.',
                    },
                  },
                  required: ['intervalMinutes'],
                },
              },
            },
          },
          responses: {
            200: wrapped('The updated registration.', 'sheet', 'Sheet'),
            400: errorResponse('Invalid value.', 'intervalMinutes must be at least 15.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such book.', 'Spreadsheet not found.'),
          },
        },
      },
      '/api/spreadsheets/{id}/import': {
        post: {
          tags: ['spreadsheets'],
          summary: 'Turn the book\'s rows into requests',
          description:
            'Needs spreadsheet.write **and** request.write. Reads every row and creates a ' +
            'request for each one not already imported -- identity is the hash of the columns ' +
            '`hashColumns` names, so a second run creates nothing. Rows are independent: one ' +
            'that cannot be read is reported and the run continues. Imported rows arrive with ' +
            '**no area** and are routed by hand from the inbox. Nothing is written back to the ' +
            'sheet.',
          parameters: [pathId('id', 'sheets.id')],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    dryRun: {
                      type: 'boolean',
                      default: false,
                      description: 'Count what would happen and write nothing.',
                    },
                  },
                },
              },
            },
          },
          responses: {
            200: wrapped('The run.', 'import', 'SheetImport'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such book, or the worksheet is gone.', 'Spreadsheet not found.'),
            409: errorResponse(
              'Not mapped, the format is gone, the sheet no longer matches the map, or the account needs reconnecting.',
              'Map the book to a format before importing it.',
            ),
            502: errorResponse('Microsoft refused or is unreachable.', 'Microsoft Graph is unavailable.'),
          },
        },
      },
      '/api/spreadsheets/{id}/baseline': {
        post: {
          tags: ['spreadsheets'],
          summary: 'Mark the rows the book has now as already seen',
          description:
            'Needs spreadsheet.write, and creates nothing. This is how a tracker that already ' +
            'carries months of history becomes usable: a line is drawn under what was handled ' +
            'before the system existed, and from then on only rows somebody adds get imported. ' +
            'Needs the mapping, because a row is identified by the hash of the columns ' +
            '`hashColumns` names — but it does **not** read or validate the values, so a row ' +
            'missing a required field can be marked, which is the normal case. Marks already ' +
            'known rows are left alone.',
          parameters: [pathId('id', 'sheets.id')],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    dryRun: {
                      type: 'boolean',
                      default: false,
                      description: 'Count what would be marked and write nothing.',
                    },
                  },
                },
              },
            },
          },
          responses: {
            200: {
              description: 'What was marked.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      rowsRead: { type: 'integer' },
                      rowsMarked: { type: 'integer', description: 'Rows that were not known before.' },
                      rowsAlreadyKnown: {
                        type: 'integer',
                        description: 'Already imported, or already marked.',
                      },
                      truncated: { type: 'boolean' },
                      dryRun: { type: 'boolean' },
                    },
                    required: ['rowsRead', 'rowsMarked', 'rowsAlreadyKnown'],
                  },
                },
              },
            },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such book, or the worksheet is gone.', 'Spreadsheet not found.'),
            409: errorResponse(
              'Not mapped, the format is gone, or the sheet no longer matches the map.',
              'Map the book to a format before marking its rows.',
            ),
            502: errorResponse('Microsoft refused or is unreachable.', 'Microsoft Graph is unavailable.'),
          },
        },
        delete: {
          tags: ['spreadsheets'],
          summary: 'Undo the marking',
          description:
            'The marked rows become unknown again and the next import brings them in. Exists ' +
            'because marking is one click with a large consequence: a decision with no way back ' +
            'would leave rows outside the system for good. Requests already imported are not ' +
            'touched — their own hash still keeps them from coming in twice.',
          parameters: [pathId('id', 'sheets.id')],
          responses: {
            200: {
              description: 'How many marks went.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { rowsCleared: { type: 'integer' } },
                    required: ['rowsCleared'],
                  },
                },
              },
            },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such book.', 'Spreadsheet not found.'),
          },
        },
      },
      '/api/spreadsheets/{id}/imports': {
        get: {
          tags: ['spreadsheets'],
          summary: 'The import runs of a book, newest first',
          parameters: [pathId('id', 'sheets.id')],
          responses: {
            200: wrapped('The runs.', 'imports', 'SheetImport', true),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such book.', 'Spreadsheet not found.'),
          },
        },
      },

      '/api/requesters': {
        get: {
          tags: ['requesters'],
          summary: 'Requester strings already in use, most used first',
          description:
            'Needs request.read. Distinct across requests and projects. `q` matches by ' +
            'prefix, case-insensitively, which is what the index on lower(requester) serves.',
          parameters: [
            { name: 'q', in: 'query', required: false, schema: { type: 'string' }, description: 'Prefix of the name.' },
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
          ],
          responses: {
            200: wrapped('The strings in use.', 'requesters', 'Requester', true),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
      },

      '/api/documents/folders': {
        get: {
          tags: ['documents'],
          summary: 'Where browsing starts',
          description:
            'Every live root. Reading is open to anyone with document.read; area grants ' +
            'decide only who writes.',
          responses: {
            200: wrapped('The folders.', 'folders', 'Folder', true),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
        post: {
          tags: ['documents'],
          summary: 'Create a folder',
          description:
            'Without `parentId`, a root owned by the caller. With it, a subfolder, which needs ' +
            'write access to the parent.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    name: { type: 'string', maxLength: 255, example: 'Diseño' },
                    parentId: { type: ['integer', 'null'] },
                  },
                  required: ['name'],
                },
              },
            },
          },
          responses: {
            201: wrapped('The folder.', 'folder', 'Folder'),
            400: errorResponse('A bad name or parentId.', 'name is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('The parent does not exist.', 'Folder not found.'),
          },
        },
      },
      '/api/documents/search': {
        get: {
          tags: ['documents'],
          summary: 'Files whose name contains the query, and projects by key or title',
          description:
            'Case-insensitive, at most 20 of each, by name. Within `folderId` the path starts ' +
            'at that folder; without it the path starts at the root, and the folders of ' +
            'projects whose key or title contains `q` come back as `folders`.',
          parameters: [
            { name: 'q', in: 'query', required: true, schema: { type: 'string', maxLength: 100 } },
            { name: 'folderId', in: 'query', required: false, schema: { type: 'integer' }, description: 'Search only beneath this folder.' },
          ],
          responses: {
            200: {
              description: 'The matching files and project folders.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      files: { type: 'array', items: { $ref: '#/components/schemas/FileHit' } },
                      folders: {
                        type: 'array',
                        description: 'Empty within `folderId`.',
                        items: { $ref: '#/components/schemas/FolderHit' },
                      },
                    },
                    required: ['files', 'folders'],
                  },
                },
              },
            },
            400: errorResponse('No q.', 'q is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('folderId does not exist or was deleted.', 'Folder not found.'),
          },
        },
      },
      '/api/documents/links': {
        get: {
          tags: ['documents'],
          summary: 'Every working share link',
          description:
            'Needs document.share. Not revoked, not expired, on a live folder; soonest to ' +
            'expire first. Tokens are never listed.',
          responses: {
            200: wrapped('The links.', 'links', 'WorkingLink', true),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
      },
      '/api/documents/folders/{id}': {
        get: {
          tags: ['documents'],
          summary: 'A folder with its subfolders, files and area grants',
          parameters: [pathId('id', 'folders.id')],
          responses: {
            200: wrapped('The folder.', 'folder', 'FolderDetail'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Folder not found.'),
          },
        },
        patch: {
          tags: ['documents'],
          summary: 'Rename and/or move a folder',
          description:
            'Only the rows change. `parentId: null` makes it a root, which only its owner may ' +
            'do; moving under another folder needs write access there too.',
          parameters: [pathId('id', 'folders.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    name: { type: 'string', maxLength: 255 },
                    parentId: { type: ['integer', 'null'] },
                  },
                },
              },
            },
          },
          responses: {
            200: wrapped('The folder.', 'folder', 'Folder'),
            400: errorResponse('A bad name, or a move into its own subtree.', 'A folder cannot be moved inside itself.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Folder not found.'),
          },
        },
        delete: {
          tags: ['documents'],
          summary: 'Delete a folder, its subtree and their files',
          description:
            'Soft delete. Needs ownership of the folder or an ancestor, or write access plus ' +
            'the `document.manage` permission (RF-USR-05).',
          parameters: [pathId('id', 'folders.id')],
          responses: {
            200: {
              description: 'The folder as it was, with counts of what went with it.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      folder: {
                        allOf: [
                          { $ref: '#/components/schemas/Folder' },
                          {
                            type: 'object',
                            properties: {
                              foldersDeleted: { type: 'integer' },
                              filesDeleted: { type: 'integer' },
                            },
                          },
                        ],
                      },
                    },
                  },
                },
              },
            },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Folder not found.'),
          },
        },
      },
      '/api/documents/folders/{id}/areas': {
        put: {
          tags: ['documents'],
          summary: 'Replace the areas a folder is shared with',
          description:
            'Inherited by everything beneath it until a folder further down carries grants of ' +
            'its own. Needs ownership, or write access plus `document.manage`.',
          parameters: [pathId('id', 'folders.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    areas: { type: 'array', items: { $ref: '#/components/schemas/FolderGrant' } },
                  },
                  required: ['areas'],
                },
              },
            },
          },
          responses: {
            200: wrapped('The grants now.', 'areas', 'FolderGrant', true),
            400: errorResponse('A bad grant or an unknown area.', "level must be 'read' or 'write'."),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Folder not found.'),
          },
        },
      },
      '/api/documents/folders/{id}/files': {
        post: {
          tags: ['documents'],
          summary: 'Upload a file',
          description:
            'The request body is the file itself, streamed, not multipart. Its name goes in ' +
            '`name`, its type in Content-Type. Needs write access to the folder.',
          parameters: [
            pathId('id', 'folders.id'),
            { name: 'name', in: 'query', required: true, schema: { type: 'string', maxLength: 255 } },
          ],
          requestBody: {
            required: true,
            content: { '*/*': { schema: { type: 'string', format: 'binary' } } },
          },
          responses: {
            201: wrapped('The file.', 'file', 'FileEntry'),
            400: errorResponse('A bad name.', 'name cannot contain slashes or control characters, or be . or ..'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Folder not found.'),
            413: errorResponse('Larger than MAX_UPLOAD_BYTES.', 'Upload exceeds 536870912 bytes.'),
            503: errorResponse('The file store did not answer.', 'File storage is unavailable.'),
          },
        },
      },
      '/api/tasks/mine': {
        get: {
          tags: ['tasks'],
          summary: 'My work',
          description:
            'RF-TSK-03: the open stages the caller is responsible for, most urgent project first, ' +
            'with their delivery. A delivered stage stays until its sign-off closes it.',
          responses: {
            200: {
              description: 'The stages.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      stages: { type: 'array', items: { $ref: '#/components/schemas/ProjectStage' } },
                    },
                  },
                },
              },
            },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
      },
      '/api/tasks/unassigned': {
        get: {
          tags: ['tasks'],
          summary: "An area's inbox",
          description:
            "Needs task.write and leading the area (coordination may read any). Unassigned open stages of the area, by urgency, never by arrival (RF-FLW-08).",
          parameters: [{ name: 'areaId', in: 'query', required: true, schema: { type: 'integer' } }],
          responses: {
            200: wrapped('The inbox.', 'items', 'InboxItem', true),
            400: errorResponse('No area.', 'areaId is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
      },
      '/api/tasks/workload': {
        get: {
          tags: ['tasks'],
          summary: "An area's load per person",
          description:
            "Needs task.write and leading the area (coordination may read any). RF-TSK-06, RF-TSK-07, RF-RPT-02. The window defaults to the next 7 days.",
          parameters: [
            { name: 'areaId', in: 'query', required: true, schema: { type: 'integer' } },
            { name: 'from', in: 'query', schema: { type: 'string', format: 'date' } },
            { name: 'to', in: 'query', schema: { type: 'string', format: 'date' } },
          ],
          responses: {
            200: jsonResponse('The members, lightest first.', 'Workload'),
            400: errorResponse('A bad window.', 'to must not be earlier than from.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
      },
      '/api/tasks/overview': {
        get: {
          tags: ['tasks'],
          summary: 'Every area the caller hands work out in, at a glance',
          description:
            "Needs task.write. Coordination gets every area; a leader, the areas they lead. Each with its inbox count and its team's load, as /api/tasks/workload shapes it.",
          parameters: [
            { name: 'from', in: 'query', schema: { type: 'string', format: 'date' } },
            { name: 'to', in: 'query', schema: { type: 'string', format: 'date' } },
          ],
          responses: {
            200: jsonResponse('The areas, by name.', 'TaskOverview'),
            400: errorResponse('A bad window.', 'to must not be earlier than from.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
      },
      '/api/tasks/review': {
        get: {
          tags: ['tasks'],
          summary: 'Delivered stages waiting for my sign-off',
          description:
            "Needs task.write. RF-FLW-03. Stages delivered and still open, in the areas the caller leads (coordination: all), most urgent project first. Each as /api/tasks/mine shapes it, plus `assignedToName`.",
          responses: {
            200: { description: '`{ stages: [...] }`.' },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
      },
      '/api/notifications': {
        get: {
          tags: ['notifications'],
          summary: 'My notifications',
          description: 'Newest first. `limit` is 1–100 (default 50); `offset` defaults to 0.',
          parameters: [
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } },
          ],
          responses: {
            200: {
              description: '`{ notifications: [...] }`.',
              content: {
                'application/json': {
                  example: {
                    notifications: [
                      {
                        id: 12,
                        userId: 3,
                        category: 'alerta',
                        type: 'proyecto',
                        title: 'Entrega por revisar',
                        message: 'Se entregó la etapa "Arte" del proyecto "Cartel" (PRY-000004) y espera tu visto bueno.',
                        sourceType: 'project_stages',
                        sourceId: 41,
                        projectId: 4,
                        createdAt: '2026-10-21T16:02:11.000Z',
                        readAt: null,
                        isRead: false,
                      },
                    ],
                  },
                },
              },
            },
            401: UNAUTHORIZED,
          },
        },
      },
      '/api/notifications/unread-count': {
        get: {
          tags: ['notifications'],
          summary: 'How many are unread',
          responses: {
            200: { description: '`{ unreadCount }`.' },
            401: UNAUTHORIZED,
          },
        },
      },
      '/api/notifications/read-all': {
        patch: {
          tags: ['notifications'],
          summary: 'Mark all read',
          responses: {
            200: { description: '`{ updated }`: how many changed.' },
            401: UNAUTHORIZED,
          },
        },
      },
      '/api/notifications/{id}/read': {
        patch: {
          tags: ['notifications'],
          summary: 'Mark one read',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
          responses: {
            200: { description: '`{ notification: { id, userId, readAt } }`.' },
            401: UNAUTHORIZED,
            404: { description: "Not the caller's, or already read." },
          },
        },
      },
      '/api/finance/projects': {
        get: {
          tags: ['finance'],
          summary: 'Projects with their finance standing, most missing invoices first',
          description:
            'Needs `finance.read` (RF-EST-08, RF-FIN-07). The open projects, or with `completed=true` the ones finance marked complete.',
          parameters: [
            {
              name: 'flag',
              in: 'query',
              schema: {
                type: 'string',
                enum: [
                  'missing_invoices',
                  'costed_no_quote',
                  'delivered_no_invoice',
                  'invoice_not_in_oficio',
                  'payment_no_folio',
                  'correction_requested',
                  'no_finance_records',
                ],
              },
            },
            { name: 'completed', in: 'query', schema: { type: 'boolean', default: false } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
          ],
          responses: {
            200: wrapped('The projects.', 'projects', 'FinanceStanding', true),
            400: errorResponse('An unknown flag.', 'flag must be one of: ...'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
      },
      '/api/finance/projects/{id}': {
        get: {
          tags: ['finance'],
          summary: "One project's standing, with its quotes and invoices",
          description: 'Needs `project.read` or `finance.read`.',
          parameters: [pathId('id', 'projects.id')],
          responses: {
            200: {
              description:
                '`{ finance: { ...FinanceStanding, quotes: [Quote], invoices: [Invoice], oficios: [Oficio], ' +
                'payments: [Payment], receipts: [Receipt] } }`.',
            },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
          },
        },
      },
      '/api/finance/projects/{id}/complete': {
        put: {
          tags: ['finance'],
          summary: "Mark a project's finance complete, or reopen it",
          description:
            'Needs `finance.write`. Complete takes it out of the working list and silences its flags; it stays editable.',
          parameters: [pathId('id', 'projects.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { type: 'object', properties: { complete: { type: 'boolean' } }, required: ['complete'] },
              },
            },
          },
          responses: {
            200: { description: 'The same body as `GET /api/finance/projects/{id}`.' },
            400: errorResponse('No `complete`.', 'complete is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
          },
        },
      },
      '/api/finance/quotes/{id}/correction': {
        post: {
          tags: ['finance'],
          summary: 'Ask for a corrected version',
          description:
            'Needs `finance.write`. Stores the note on the record and notifies whoever uploaded it; any edit ' +
            'clears it. Asking again replaces the note and notifies again.',
          parameters: [pathId('id', 'quotes.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { type: 'object', properties: { note: { type: 'string' } }, required: ['note'] },
              },
            },
          },
          responses: {
            200: wrapped('The quote.', 'quote', 'Quote'),
            400: errorResponse('No note.', 'note is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Record not found.'),
          },
        },
      },
      '/api/finance/invoices/{id}/correction': {
        post: {
          tags: ['finance'],
          summary: 'Ask for a corrected version',
          description:
            'Needs `finance.write`. Stores the note on the record and notifies whoever uploaded it; any edit ' +
            'clears it. Asking again replaces the note and notifies again.',
          parameters: [pathId('id', 'invoices.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { type: 'object', properties: { note: { type: 'string' } }, required: ['note'] },
              },
            },
          },
          responses: {
            200: wrapped('The invoice.', 'invoice', 'Invoice'),
            400: errorResponse('No note.', 'note is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Record not found.'),
          },
        },
      },
      '/api/finance/oficios/{id}/correction': {
        post: {
          tags: ['finance'],
          summary: 'Ask for a corrected version',
          description:
            'Needs `finance.write`. Stores the note on the record and notifies whoever uploaded it; any edit ' +
            'clears it. Asking again replaces the note and notifies again.',
          parameters: [pathId('id', 'oficios.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { type: 'object', properties: { note: { type: 'string' } }, required: ['note'] },
              },
            },
          },
          responses: {
            200: wrapped('The oficio.', 'oficio', 'Oficio'),
            400: errorResponse('No note.', 'note is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Record not found.'),
          },
        },
      },
      '/api/finance/payments/{id}/correction': {
        post: {
          tags: ['finance'],
          summary: 'Ask for a corrected version',
          description:
            'Needs `finance.write`. Stores the note on the record and notifies whoever uploaded it; any edit ' +
            'clears it. Asking again replaces the note and notifies again.',
          parameters: [pathId('id', 'payments.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { type: 'object', properties: { note: { type: 'string' } }, required: ['note'] },
              },
            },
          },
          responses: {
            200: wrapped('The payment.', 'payment', 'Payment'),
            400: errorResponse('No note.', 'note is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Record not found.'),
          },
        },
      },
      '/api/finance/receipts/{id}/correction': {
        post: {
          tags: ['finance'],
          summary: 'Ask for a corrected version',
          description:
            'Needs `finance.write`. Stores the note on the record and notifies whoever uploaded it; any edit ' +
            'clears it. Asking again replaces the note and notifies again.',
          parameters: [pathId('id', 'receipts.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { type: 'object', properties: { note: { type: 'string' } }, required: ['note'] },
              },
            },
          },
          responses: {
            200: wrapped('The receipt.', 'receipt', 'Receipt'),
            400: errorResponse('No note.', 'note is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Record not found.'),
          },
        },
      },
      '/api/finance/providers': {
        get: {
          tags: ['finance'],
          summary: 'Providers, by a name fragment',
          parameters: [{ name: 'q', in: 'query', schema: { type: 'string' } }],
          responses: {
            200: wrapped('The providers.', 'providers', 'Provider', true),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
        post: {
          tags: ['finance'],
          summary: 'Register a provider',
          description: 'Needs `project.write` or `finance.write`, so an upload never stalls on a missing name.',
          requestBody: jsonBody('Provider'),
          responses: {
            201: wrapped('The provider.', 'provider', 'Provider'),
            400: errorResponse('A bad field.', 'rfc is not a valid RFC.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            409: errorResponse('The name is taken.', 'A provider with that name already exists.'),
          },
        },
      },
      '/api/finance/providers/{id}': {
        get: {
          tags: ['finance'],
          summary: 'One provider',
          parameters: [pathId('id', 'providers.id')],
          responses: {
            200: wrapped('The provider.', 'provider', 'Provider'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Provider not found.'),
          },
        },
        patch: {
          tags: ['finance'],
          summary: 'Correct a provider',
          description: 'Needs `finance.write`. Send only what changes.',
          parameters: [pathId('id', 'providers.id')],
          requestBody: jsonBody('Provider'),
          responses: {
            200: wrapped('The provider.', 'provider', 'Provider'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Provider not found.'),
            409: errorResponse('The name is taken.', 'A provider with that name already exists.'),
          },
        },
        delete: {
          tags: ['finance'],
          summary: 'Delete a provider',
          description: 'Needs `finance.write`. A soft delete: quotes and invoices keep pointing at it.',
          parameters: [pathId('id', 'providers.id')],
          responses: {
            200: wrapped('The deleted provider.', 'provider', 'Provider'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Provider not found.'),
          },
        },
      },
      '/api/finance/quotes': {
        get: {
          tags: ['finance'],
          summary: 'Quotes across projects, newest first',
          description: 'Needs `finance.read` (RF-FIN-04).',
          parameters: [
            { name: 'correction', in: 'query', schema: { type: 'boolean' }, description: 'With or without a pending correction request.' },
            { name: 'projectId', in: 'query', schema: { type: 'integer' } },
          ],
          responses: {
            200: wrapped('The quotes.', 'quotes', 'Quote', true),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
      },
      '/api/finance/projects/{id}/quotes': {
        post: {
          tags: ['finance'],
          summary: 'Record a quote on a project',
          description:
            "Needs `project.write` or `finance.write`. `fileId` must be a live file in the project's folder.",
          parameters: [pathId('id', 'projects.id')],
          requestBody: jsonBody('Quote'),
          responses: {
            201: wrapped('The quote.', 'quote', 'Quote'),
            400: errorResponse(
              'A bad amount, an unknown provider or a file outside the project.',
              "fileId is not a file in this project's folder.",
            ),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
            409: errorResponse('The project is marked as having no finance.', 'This project is marked as having no finance.'),
          },
        },
      },
      '/api/finance/quotes/{id}': {
        get: {
          tags: ['finance'],
          summary: 'One quote',
          parameters: [pathId('id', 'quotes.id')],
          responses: {
            200: wrapped('The quote.', 'quote', 'Quote'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Quote not found.'),
          },
        },
        patch: {
          tags: ['finance'],
          summary: 'Correct a quote',
          description: 'Needs `project.write` or `finance.write`. Send only what changes; clears a correction request.',
          parameters: [pathId('id', 'quotes.id')],
          requestBody: jsonBody('Quote'),
          responses: {
            200: wrapped('The quote.', 'quote', 'Quote'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Quote not found.'),
          },
        },
        delete: {
          tags: ['finance'],
          summary: 'Delete a quote no invoice points at',
          description: 'Needs `project.write` or `finance.write`.',
          parameters: [pathId('id', 'quotes.id')],
          responses: {
            200: wrapped('The deleted quote.', 'quote', 'Quote'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Quote not found.'),
            409: errorResponse('An invoice points at it.', 'A quote an invoice points at cannot be deleted.'),
          },
        },
      },
      '/api/finance/invoices': {
        get: {
          tags: ['finance'],
          summary: 'Invoices across projects, newest first',
          description: 'Needs `finance.read` (RF-FIN-09).',
          parameters: [
            { name: 'correction', in: 'query', schema: { type: 'boolean' }, description: 'With or without a pending correction request.' },
            { name: 'projectId', in: 'query', schema: { type: 'integer' } },
          ],
          responses: {
            200: wrapped('The invoices.', 'invoices', 'Invoice', true),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
      },
      '/api/finance/projects/{id}/invoices': {
        post: {
          tags: ['finance'],
          summary: 'Upload an invoice to a project',
          description:
            'Needs `project.write` or `finance.write`. Only `amount` is required (RF-FIN-06).',
          parameters: [pathId('id', 'projects.id')],
          requestBody: jsonBody('Invoice'),
          responses: {
            201: wrapped('The invoice.', 'invoice', 'Invoice'),
            400: errorResponse('A bad field, or a reference outside the project.', 'quoteId is not a quote of this project.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
            409: errorResponse(
              'The fiscal folio is already uploaded, or the project is marked as having no finance.',
              'An invoice with that fiscal folio is already uploaded.',
            ),
          },
        },
      },
      '/api/finance/invoices/{id}': {
        get: {
          tags: ['finance'],
          summary: 'One invoice',
          parameters: [pathId('id', 'invoices.id')],
          responses: {
            200: wrapped('The invoice.', 'invoice', 'Invoice'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Invoice not found.'),
          },
        },
        patch: {
          tags: ['finance'],
          summary: 'Correct an invoice',
          description: 'Needs `project.write` or `finance.write`. Send only what changes; clears a correction request.',
          parameters: [pathId('id', 'invoices.id')],
          requestBody: jsonBody('Invoice'),
          responses: {
            200: wrapped('The invoice.', 'invoice', 'Invoice'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Invoice not found.'),
            409: errorResponse('The fiscal folio is taken.', 'An invoice with that fiscal folio is already uploaded.'),
          },
        },
        delete: {
          tags: ['finance'],
          summary: 'Delete an invoice',
          description: 'Needs `project.write` or `finance.write`.',
          parameters: [pathId('id', 'invoices.id')],
          responses: {
            200: wrapped('The deleted invoice.', 'invoice', 'Invoice'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Invoice not found.'),
          },
        },
      },
      '/api/finance/oficios': {
        get: {
          tags: ['finance'],
          summary: 'Oficios across projects',
          description: 'Needs `finance.read`.',
          parameters: [
            { name: 'correction', in: 'query', schema: { type: 'boolean' }, description: 'With or without a pending correction request.' },
            { name: 'projectId', in: 'query', schema: { type: 'integer' } },
          ],
          responses: { 200: wrapped('The oficios.', 'oficios', 'Oficio', true), 401: UNAUTHORIZED, 403: FORBIDDEN },
        },
      },
      '/api/finance/projects/{id}/oficios': {
        post: {
          tags: ['finance'],
          summary: 'Issue an oficio with some of the project invoices',
          description:
            'Needs `finance.write`. Its invoices must be of this project and in no other oficio.',
          parameters: [pathId('id', 'projects.id')],
          requestBody: jsonBody('Oficio'),
          responses: {
            201: wrapped('The oficio.', 'oficio', 'Oficio'),
            400: errorResponse('A bad field or an invoice of another project.', 'Invoice 7 is not an invoice of this project.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
            409: errorResponse(
              'The folio is used, an invoice is taken, or the project has no finance.',
              'Invoice 7 is already in another oficio.',
            ),
          },
        },
      },
      '/api/finance/oficios/{id}': {
        get: {
          tags: ['finance'],
          summary: 'One oficio',
          parameters: [pathId('id', 'oficios.id')],
          responses: {
            200: wrapped('The oficio.', 'oficio', 'Oficio'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Oficio not found.'),
          },
        },
        patch: {
          tags: ['finance'],
          summary: 'Correct an oficio',
          description:
            'Needs `finance.write`. Send only what changes; `invoiceIds` replaces its invoices. Clears a correction request.',
          parameters: [pathId('id', 'oficios.id')],
          requestBody: jsonBody('Oficio'),
          responses: {
            200: wrapped('The oficio.', 'oficio', 'Oficio'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Oficio not found.'),
            409: errorResponse('The folio is used, or an invoice is in another oficio.', 'Invoice 7 is already in another oficio.'),
          },
        },
        delete: {
          tags: ['finance'],
          summary: 'Delete an oficio',
          description: 'Needs `finance.write`. Its invoices are released.',
          parameters: [pathId('id', 'oficios.id')],
          responses: {
            200: wrapped('The deleted oficio.', 'oficio', 'Oficio'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Oficio not found.'),
          },
        },
      },
      '/api/finance/payments': {
        get: {
          tags: ['finance'],
          summary: 'Payments across projects',
          description: 'Needs `finance.read`. `missingFolio=true` keeps those without a tracking folio (RF-FIN-14).',
          parameters: [
            { name: 'direction', in: 'query', schema: { type: 'string', enum: ['incoming', 'outgoing'] } },
            { name: 'projectId', in: 'query', schema: { type: 'integer' } },
            { name: 'missingFolio', in: 'query', schema: { type: 'boolean' } },
          ],
          responses: { 200: wrapped('The payments.', 'payments', 'Payment', true), 401: UNAUTHORIZED, 403: FORBIDDEN },
        },
      },
      '/api/finance/projects/{id}/payments': {
        post: {
          tags: ['finance'],
          summary: 'Record a payment',
          description:
            'Needs `finance.write`. `incoming` names an oficio of the project, `outgoing` one of its invoices; ' +
            'the oficio or invoice shows its `balance`.',
          parameters: [pathId('id', 'projects.id')],
          requestBody: jsonBody('Payment'),
          responses: {
            201: wrapped('The payment.', 'payment', 'Payment'),
            400: errorResponse('A bad field or a target of another project.', 'oficioId is not an oficio of this project.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
            409: errorResponse('The project has no finance.', 'This project is marked as having no finance.'),
          },
        },
      },
      '/api/finance/payments/{id}': {
        get: {
          tags: ['finance'],
          summary: 'One payment',
          parameters: [pathId('id', 'payments.id')],
          responses: {
            200: wrapped('The payment.', 'payment', 'Payment'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Payment not found.'),
          },
        },
        patch: {
          tags: ['finance'],
          summary: 'Correct a payment, typically adding its tracking folio',
          description: 'Needs `finance.write`. Direction and target are fixed. Clears a correction request.',
          parameters: [pathId('id', 'payments.id')],
          requestBody: jsonBody('Payment'),
          responses: {
            200: wrapped('The payment.', 'payment', 'Payment'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Payment not found.'),
          },
        },
        delete: {
          tags: ['finance'],
          summary: 'Delete a payment',
          description: 'Needs `finance.write`.',
          parameters: [pathId('id', 'payments.id')],
          responses: {
            200: wrapped('The deleted payment.', 'payment', 'Payment'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Payment not found.'),
          },
        },
      },
      '/api/finance/receipts': {
        get: {
          tags: ['finance'],
          summary: 'Referenced receipts across projects',
          description: 'Needs `finance.read`.',
          parameters: [
            { name: 'correction', in: 'query', schema: { type: 'boolean' }, description: 'With or without a pending correction request.' },
            { name: 'projectId', in: 'query', schema: { type: 'integer' } },
          ],
          responses: { 200: wrapped('The receipts.', 'receipts', 'Receipt', true), 401: UNAUTHORIZED, 403: FORBIDDEN },
        },
      },
      '/api/finance/projects/{id}/receipts': {
        post: {
          tags: ['finance'],
          summary: 'Record a referenced receipt',
          description: 'Needs `finance.write` (RF-FIN-15).',
          parameters: [pathId('id', 'projects.id')],
          requestBody: jsonBody('Receipt'),
          responses: {
            201: wrapped('The receipt.', 'receipt', 'Receipt'),
            400: errorResponse('A bad field or a quote of another project.', 'quoteId is not a quote of this project.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such project.', 'Project not found.'),
            409: errorResponse('The project has no finance.', 'This project is marked as having no finance.'),
          },
        },
      },
      '/api/finance/receipts/{id}': {
        get: {
          tags: ['finance'],
          summary: 'One receipt',
          parameters: [pathId('id', 'receipts.id')],
          responses: {
            200: wrapped('The receipt.', 'receipt', 'Receipt'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such receipt.', 'Receipt not found.'),
          },
        },
        patch: {
          tags: ['finance'],
          summary: 'Correct a receipt',
          description: 'Needs `finance.write`. Clears a correction request.',
          parameters: [pathId('id', 'receipts.id')],
          requestBody: jsonBody('Receipt'),
          responses: {
            200: wrapped('The receipt.', 'receipt', 'Receipt'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such receipt.', 'Receipt not found.'),
          },
        },
        delete: {
          tags: ['finance'],
          summary: 'Delete a receipt',
          description: 'Needs `finance.write`. A soft delete.',
          parameters: [pathId('id', 'receipts.id')],
          responses: {
            200: wrapped('The deleted receipt.', 'receipt', 'Receipt'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such receipt.', 'Receipt not found.'),
          },
        },
      },
      '/api/calendar': {
        get: {
          tags: ['calendar'],
          summary: 'What happens on a span of days',
          description:
            'Needs calendar.read. `scope=mine` is the caller\'s own stages and absences; `area` everything of their areas (or of `areaId`); `all` every area, coordination only. Global events and the closure windows come with every scope. At most 92 days.',
          parameters: [
            { name: 'from', in: 'query', required: true, schema: { type: 'string', format: 'date' } },
            { name: 'to', in: 'query', required: true, schema: { type: 'string', format: 'date' } },
            { name: 'scope', in: 'query', schema: { type: 'string', enum: ['mine', 'area', 'all'], default: 'area' } },
            { name: 'areaId', in: 'query', schema: { type: 'integer' } },
            { name: 'userId', in: 'query', schema: { type: 'integer' } },
          ],
          responses: {
            200: {
              description: '`{ from, to, events: CalendarEvent[], closures: PeriodClosure[] }`.',
            },
            400: errorResponse('A bad span or scope.', 'A calendar read covers at most 92 days.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
      },
      '/api/calendar/events': {
        post: {
          tags: ['calendar'],
          summary: 'Create a global event',
          description: 'Needs calendar.write. A festivo or general event that everyone sees, once or repeating.',
          requestBody: jsonBody('CalendarEventInput'),
          responses: {
            201: { description: 'The event.' },
            400: errorResponse('A bad payload or an unsupported rule.', 'endsAt must be after startsAt.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
      },
      '/api/calendar/events/{eventId}': {
        patch: {
          parameters: [pathId('eventId', 'A global event.')],
          tags: ['calendar'],
          summary: 'Change or move a global event',
          description: 'Needs calendar.write. Stage and absence events are not global and answer 404.',
          requestBody: jsonBody('CalendarEventInput'),
          responses: {
            200: { description: 'The event.' },
            400: errorResponse('A bad payload.', 'endsAt must be after startsAt.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Not a global event.', 'Global event not found.'),
          },
        },
        delete: {
          parameters: [pathId('eventId', 'A global event.')],
          tags: ['calendar'],
          summary: 'Delete a global event',
          responses: {
            204: { description: 'Deleted.' },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Not a global event.', 'Global event not found.'),
          },
        },
      },
      '/api/calendar/notes': {
        post: {
          tags: ['calendar'],
          summary: 'Stick a note on a day',
          description:
            'Needs calendar.read. personal: only the author reads it; area: the members of an area the author is in; global: everyone, coordination only.',
          requestBody: jsonBody('CalendarNote'),
          responses: {
            201: { description: 'The note.' },
            400: errorResponse('A bad payload.', 'day is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
      },
      '/api/calendar/notes/{noteId}': {
        patch: {
          parameters: [pathId('noteId', 'A note.')],
          tags: ['calendar'],
          summary: 'Rewrite a note or move it to another day',
          description: 'Only its author; coordination may also change a global note.',
          requestBody: jsonBody('CalendarNote'),
          responses: {
            200: { description: 'The note.' },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such note.', 'Note not found.'),
          },
        },
        delete: {
          parameters: [pathId('noteId', 'A note.')],
          tags: ['calendar'],
          summary: 'Remove a note',
          responses: {
            204: { description: 'Removed.' },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such note.', 'Note not found.'),
          },
        },
      },
      '/api/calendar/closures': {
        get: {
          tags: ['calendar'],
          summary: 'Every semester closure window',
          description: 'Needs calendar.read. RF-CAL-03.',
          responses: {
            200: wrapped('Earliest first.', 'items', 'PeriodClosure', true),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
        post: {
          tags: ['calendar'],
          summary: 'Add a closure window',
          description: 'Needs calendar.write. Windows never overlap; costed projects inside one are marked, not blocked.',
          requestBody: jsonBody('PeriodClosure'),
          responses: {
            201: { description: 'The window.' },
            400: errorResponse('A bad payload.', 'startsOn and endsOn are required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            409: errorResponse('It overlaps another window.', 'That window overlaps another closure window.'),
          },
        },
      },
      '/api/calendar/closures/{closureId}': {
        patch: {
          parameters: [pathId('closureId', 'A closure window.')],
          tags: ['calendar'],
          summary: 'Change or move a closure window',
          requestBody: jsonBody('PeriodClosure'),
          responses: {
            200: { description: 'The window.' },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such window.', 'Closure window not found.'),
            409: errorResponse('It overlaps another window.', 'That window overlaps another closure window.'),
          },
        },
        delete: {
          parameters: [pathId('closureId', 'A closure window.')],
          tags: ['calendar'],
          summary: 'Delete a closure window',
          responses: {
            204: { description: 'Deleted.' },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such window.', 'Closure window not found.'),
          },
        },
      },
      '/api/tasks/stages/{stageId}/approvals': {
        post: {
          tags: ['tasks'],
          summary: 'Sign a stage off from the review queue',
          description:
            "Needs task.write and leading the stage's area (coordination: any). The same sign-off as POST /api/projects/{id}/stages/{stageId}/approvals, without needing project.write.",
          parameters: [pathId('stageId', 'project_stages.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['decision'],
                  properties: {
                    decision: { type: 'string', enum: ['approved', 'rejected'] },
                    comment: { type: ['string', 'null'] },
                  },
                },
              },
            },
          },
          responses: {
            201: { description: 'As the project sign-off: `{ approval, stage, reopened, opened }`.' },
            400: errorResponse('A bad decision.', 'decision must be "approved" or "rejected".'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such stage.', 'Stage not found.'),
            409: errorResponse('Not open, or owes values.', 'Only an open stage can be signed off; this one is done.'),
          },
        },
      },
      '/api/tasks/stages/{stageId}/assignee': {
        put: {
          tags: ['tasks'],
          summary: 'Hand an inbox stage to a member',
          description:
            "Needs task.write and leading the stage's area. `userId` null sends it back to the inbox.",
          parameters: [pathId('stageId', 'project_stages.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { type: 'object', properties: { userId: { type: ['integer', 'null'] } } },
              },
            },
          },
          responses: {
            200: { description: '`{ stage: { id, assignedTo } }`.' },
            400: errorResponse('Not a member of the area.', "The assignee must be a member of the stage's area."),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such stage.', 'Stage not found.'),
            409: errorResponse('The stage is done or cancelled.', 'A done stage cannot be reassigned.'),
          },
        },
      },
      '/api/tasks/stages/{stageId}/folder': {
        get: {
          tags: ['tasks'],
          summary: "The folder a stage's delivery file goes in",
          description:
            "RF-TSK-03: the project's folder, for the stage's assignee, a leader of its area or coordination. Needs task.read.",
          parameters: [pathId('stageId', 'project_stages.id')],
          responses: {
            200: { description: '`{ folder }`, as GET /api/documents/folders/{id}.' },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such stage.', 'Stage not found.'),
          },
        },
      },
      '/api/tasks/stages/{stageId}/delivery': {
        put: {
          tags: ['tasks'],
          summary: 'Deliver an open stage from «Mis tareas»',
          description:
            'RF-TSK-03: the same delivery as the project route, with task.read instead of project.read.',
          parameters: [pathId('stageId', 'project_stages.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    note: { type: 'string', maxLength: 4000 },
                    fileId: { type: ['integer', 'null'], description: 'files.id' },
                  },
                  required: ['note'],
                },
              },
            },
          },
          responses: {
            200: wrapped('The stage.', 'stage', 'ProjectStage'),
            400: errorResponse('No note, or a file the caller cannot read.', 'note is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such stage.', 'Stage not found.'),
            409: errorResponse('The stage is not open.', 'Only an open stage takes a delivery.'),
          },
        },
      },
      '/api/projects/{id}/stages/{stageId}/delivery': {
        put: {
          tags: ['projects'],
          summary: 'Deliver an open stage',
          description:
            'RF-FLW-03: the written evidence of what the stage delivered and, optionally, a file ' +
            "already uploaded (normally to the project's folder) that the caller can read. Needs " +
            "project.read plus being the stage's assignee, a leader of its area, or holding " +
            'project.write and taking part in the project. A second delivery replaces the first; a ' +
            'rerun starts blank.',
          parameters: [pathId('id', 'projects.id'), pathId('stageId', 'project_stages.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    note: { type: 'string', maxLength: 4000 },
                    fileId: { type: ['integer', 'null'], description: 'files.id' },
                  },
                  required: ['note'],
                },
              },
            },
          },
          responses: {
            200: wrapped('The stage.', 'stage', 'ProjectStage'),
            400: errorResponse('No note, or a file the caller cannot read.', 'note is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such stage in that project.', 'Stage not found for that project.'),
            409: errorResponse('The stage is not open.', 'Only an open stage takes a delivery.'),
          },
        },
      },
      '/api/documents/retention': {
        get: {
          tags: ['documents'],
          summary: 'How long files live',
          description:
            'Months a file lives once its project is closed or archived, or since upload when ' +
            'it is under no project. Files of open projects never expire. A daily sweep ' +
            'soft-deletes what is past it, logs `file_expired` and reclaims the bytes.',
          responses: {
            200: wrapped('The retention.', 'retention', 'Retention'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
        put: {
          tags: ['documents'],
          summary: 'Change how long files live',
          description: 'Needs `document.manage`.',
          requestBody: jsonBody('Retention'),
          responses: {
            200: wrapped('The retention now.', 'retention', 'Retention'),
            400: errorResponse('Not a positive integer.', 'months must be a positive integer.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
          },
        },
      },
      '/api/documents/{id}': {
        get: {
          tags: ['documents'],
          summary: "A file's metadata",
          parameters: [pathId('id', 'files.id')],
          responses: {
            200: wrapped('The file.', 'file', 'FileEntry'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'File not found.'),
          },
        },
        patch: {
          tags: ['documents'],
          summary: 'Rename and/or move a file',
          description: 'Only the row changes. Needs write where it is and where it goes.',
          parameters: [pathId('id', 'files.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    name: { type: 'string', maxLength: 255 },
                    folderId: { type: 'integer' },
                  },
                },
              },
            },
          },
          responses: {
            200: wrapped('The file.', 'file', 'FileEntry'),
            400: errorResponse('A bad name or folderId.', 'name is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'File not found.'),
          },
        },
        delete: {
          tags: ['documents'],
          summary: 'Delete a file',
          description:
            'Soft delete; the bytes stay in MinIO. Needs to be the author of the file, own the ' +
            'folder, or have write access plus `document.manage`.',
          parameters: [pathId('id', 'files.id')],
          responses: {
            200: wrapped('The file as it was.', 'file', 'FileEntry'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'File not found.'),
          },
        },
      },
      '/api/documents/{id}/content': {
        get: {
          tags: ['documents'],
          summary: 'Download a file',
          description: 'Streamed, with Content-Disposition: attachment and the stored type.',
          parameters: [pathId('id', 'files.id')],
          responses: {
            200: {
              description: 'The bytes.',
              content: { '*/*': { schema: { type: 'string', format: 'binary' } } },
            },
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'File not found.'),
            503: errorResponse('The file store did not answer.', 'File storage is unavailable.'),
          },
        },
      },
      '/api/documents/folders/{id}/links': {
        get: {
          tags: ['documents'],
          summary: 'Working share links on a folder',
          description:
            'Not revoked and not expired, newest first. Needs `document.share` and read access.',
          parameters: [pathId('id', 'folders.id')],
          responses: {
            200: wrapped('The links, without tokens.', 'links', 'ShareLink', true),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Folder not found.'),
          },
        },
        post: {
          tags: ['documents'],
          summary: 'Issue a read-only share link to a folder',
          description:
            'Anyone holding the token can browse the folder and everything beneath it and ' +
            'download its files, without an account, until `expiresAt` (RF-EXT-03). Needs ' +
            '`document.share` and read access to the folder. The token is in this response ' +
            'only: it is stored hashed and cannot be shown again.',
          parameters: [pathId('id', 'folders.id')],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { expiresAt: { type: 'string', format: 'date-time' } },
                  required: ['expiresAt'],
                },
                example: { expiresAt: '2026-11-01T00:00:00-06:00' },
              },
            },
          },
          responses: {
            201: {
              description: 'The link and its token. Open it at /api/shared/{token}.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      link: {
                        allOf: [
                          { $ref: '#/components/schemas/ShareLink' },
                          { type: 'object', properties: { token: { type: 'string' } } },
                        ],
                      },
                    },
                  },
                },
              },
            },
            400: errorResponse('expiresAt missing, malformed or past.', 'expiresAt must be in the future.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Missing or deleted.', 'Folder not found.'),
          },
        },
      },
      '/api/documents/links/{id}': {
        delete: {
          tags: ['documents'],
          summary: 'Revoke a share link',
          description:
            'Stops it at once instead of waiting for its expiry. Needs `document.share` and ' +
            'read access to its folder.',
          parameters: [pathId('id', 'access_tokens.id')],
          responses: {
            200: wrapped('The link, revoked.', 'link', 'ShareLink'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('Unknown, already revoked, or its folder deleted.', 'Link not found.'),
          },
        },
      },
      '/api/shared/{token}': {
        get: {
          tags: ['documents'],
          summary: 'Open a share link',
          description: 'No session: the token is the credential. Read-only; there are no write routes.',
          security: [],
          parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            200: {
              description: 'The linked folder.',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/SharedFolder' } } },
            },
            404: errorResponse(
              'Unknown, revoked or expired, or its folder was deleted.',
              'This link does not exist or has expired.',
            ),
          },
        },
      },
      '/api/shared/{token}/folders/{id}': {
        get: {
          tags: ['documents'],
          summary: 'A folder beneath a share link',
          security: [],
          parameters: [
            { name: 'token', in: 'path', required: true, schema: { type: 'string' } },
            pathId('id', 'folders.id'),
          ],
          responses: {
            200: {
              description: 'The folder.',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/SharedFolder' } } },
            },
            404: errorResponse('The link does not work, or the folder is not beneath it.', 'Folder not found.'),
          },
        },
      },
      '/api/shared/{token}/files/{id}/content': {
        get: {
          tags: ['documents'],
          summary: 'Download a file through a share link',
          description: 'Logged as file_downloaded with no user and the link id.',
          security: [],
          parameters: [
            { name: 'token', in: 'path', required: true, schema: { type: 'string' } },
            pathId('id', 'files.id'),
          ],
          responses: {
            200: {
              description: 'The bytes.',
              content: { '*/*': { schema: { type: 'string', format: 'binary' } } },
            },
            404: errorResponse('The link does not work, or the file is not beneath it.', 'File not found.'),
            503: errorResponse('The file store did not answer.', 'File storage is unavailable.'),
          },
        },
      },
      '/api/statuses': {
        get: {
          tags: ['statuses'],
          summary: 'The catalogue, global plus one area',
          description:
            'Without `areaId`, the global catalogue alone. With it, that area\'s statuses and ' +
            'the global ones, globals first then by sortOrder.',
          parameters: [
            { name: 'areaId', in: 'query', required: false, schema: { type: 'integer', minimum: 1 } },
            {
              name: 'includeInactive',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['true', 'false'] },
              description: 'Send `true` to include deactivated statuses.',
            },
          ],
          responses: {
            200: wrapped('The statuses.', 'statuses', 'Status', true),
            400: errorResponse('A bad areaId.', 'areaId must be a positive integer.'),
            401: UNAUTHORIZED,
          },
        },
        post: {
          tags: ['statuses'],
          summary: 'Add a status to a catalogue',
          description: 'Needs status.manage.',
          requestBody: jsonBody('CreateStatusRequest'),
          responses: {
            201: wrapped('The status.', 'status', 'Status'),
            400: errorResponse('A bad code, label or area.', 'code must be snake_case: a lowercase letter, then letters, digits or _ (50 max).'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            409: errorResponse('The code exists in that catalogue.', 'That catalogue already has a status with that code.'),
          },
        },
      },
      '/api/statuses/{id}': {
        get: {
          tags: ['statuses'],
          summary: 'One status',
          parameters: [pathId('id', 'statuses.id')],
          responses: {
            200: wrapped('The status.', 'status', 'Status'),
            400: errorResponse('The id is not a positive integer.', 'Invalid status id.'),
            401: UNAUTHORIZED,
            404: errorResponse('No such status.', 'Status not found.'),
          },
        },
        patch: {
          tags: ['statuses'],
          summary: 'Edit a status',
          parameters: [pathId('id', 'statuses.id')],
          requestBody: jsonBody('UpdateStatusRequest'),
          responses: {
            200: wrapped('The status after the change.', 'status', 'Status'),
            400: errorResponse('Nothing valid to update.', 'Nothing to update: send label, sortOrder, isTerminal or isActive.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such status.', 'Status not found.'),
          },
        },
        delete: {
          tags: ['statuses'],
          summary: 'Deactivate a status',
          description:
            'Needs status.manage. Deactivates rather than deletes: requests and projects ' +
            'reference the row, so it leaves the pickers without rewriting history.',
          parameters: [pathId('id', 'statuses.id')],
          responses: {
            200: wrapped('The deactivated status.', 'status', 'Status'),
            400: errorResponse('The id is not a positive integer.', 'Invalid status id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such status.', 'Status not found.'),
            409: errorResponse('It is already inactive.', 'Status is already inactive.'),
          },
        },
      },

      '/api/data-types': {
        get: {
          tags: ['data-types'],
          summary: 'Every active field type',
          responses: {
            200: wrapped('The active types.', 'dataTypes', 'DataType', true),
            401: UNAUTHORIZED,
          },
        },
      },
      '/api/data-types/{code}': {
        get: {
          tags: ['data-types'],
          summary: 'One field type by code',
          parameters: [
            { name: 'code', in: 'path', required: true, schema: { type: 'string' }, description: 'data_types.code' },
          ],
          responses: {
            200: wrapped('The type.', 'dataType', 'DataType'),
            401: UNAUTHORIZED,
            404: errorResponse('No such type.', 'Data type not found.'),
          },
        },
      },

      '/api/schemas': {
        get: {
          tags: ['schemas'],
          summary: 'List all schemas and their latest version',
          description: 'Reads are open to any signed-in user.',
          responses: {
            200: wrapped('Every schema with its latest version.', 'schemas', 'Schema', true),
            401: UNAUTHORIZED,
          },
        },
        post: {
          tags: ['schemas'],
          summary: 'Create a schema and its first version',
          description: 'Needs schema.manage. Creates the base schema and its first version in one go.',
          requestBody: jsonBody('CreateSchemaRequest'),
          responses: {
            201: wrapped('The created schema.', 'schema', 'Schema'),
            400: errorResponse(
              'Missing fields, an invalid code/name, or a key that already exists with another type.',
              'Field "numero_orden" already exists as "text" in Papel institucional, so it cannot be published as "date". Reuse it with that type, or pick another key.',
            ),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            409: errorResponse('The code is taken.', 'A schema with that code already exists.'),
          },
        },
      },
      '/api/schemas/{id}': {
        get: {
          tags: ['schemas'],
          summary: 'Get a specific schema and its latest version',
          description: 'Reads are open to any signed-in user.',
          parameters: [pathId('id', 'schemas.id')],
          responses: {
            200: wrapped('The schema.', 'schema', 'Schema'),
            400: errorResponse('The id is not a positive integer.', 'Invalid schema id.'),
            401: UNAUTHORIZED,
            404: errorResponse('No such schema.', 'Schema not found.'),
          },
        },
        patch: {
          tags: ['schemas'],
          summary: 'Rename a schema or flip its active flag',
          description: 'Needs schema.manage. Reactivation goes through here with `isActive: true`.',
          parameters: [pathId('id', 'schemas.id')],
          requestBody: jsonBody('UpdateSchemaRequest'),
          responses: {
            200: wrapped('The schema after the change.', 'schema', 'Schema'),
            400: errorResponse('Nothing valid to update.', 'Nothing to update: send name or isActive.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such schema.', 'Schema not found.'),
          },
        },
        delete: {
          tags: ['schemas'],
          summary: 'Deactivate a schema',
          description: 'Needs schema.manage. Soft-deletes the schema (deactivates it).',
          parameters: [pathId('id', 'schemas.id')],
          responses: {
            200: wrapped('The deactivated schema.', 'schema', 'Schema'),
            400: errorResponse('The id is not a positive integer.', 'Invalid schema id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such schema.', 'Schema not found.'),
            409: errorResponse('The schema is already inactive.', 'Schema is already inactive.'),
          },
        },
      },
      '/api/schemas/{id}/versions': {
        get: {
          tags: ['schemas'],
          summary: 'Every version of a schema, newest first',
          parameters: [pathId('id', 'schemas.id')],
          responses: {
            200: wrapped('The versions.', 'versions', 'SchemaVersion', true),
            400: errorResponse('The id is not a positive integer.', 'Invalid schema id.'),
            401: UNAUTHORIZED,
            404: errorResponse('No such schema.', 'Schema not found.'),
          },
        },
        post: {
          tags: ['schemas'],
          summary: 'Publish the next version of the schema',
          description:
            'Needs schema.manage. Earlier versions are immutable (a trigger rejects the ' +
            'UPDATE); requests captured under them keep reading as they were. Refused on an ' +
            'inactive schema.',
          parameters: [pathId('id', 'schemas.id')],
          requestBody: jsonBody('CreateSchemaVersionRequest'),
          responses: {
            201: wrapped('The created version.', 'version', 'SchemaVersion'),
            400: errorResponse(
              'Missing fields or invalid payload.',
              'Section "deliverables" is required and must be an array.',
            ),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such schema.', 'Schema not found.'),
            409: errorResponse('The schema is inactive.', 'Cannot create a version for an inactive schema.'),
          },
        },
      },
      '/api/schemas/field-keys': {
        get: {
          tags: ['schemas'],
          summary: 'The field vocabulary: every key ever published',
          description:
            'What the format builder reads to autofill a key that already exists instead of ' +
            'letting somebody re-invent it. Keys from retired versions are included -- they have ' +
            'captured data under them, so they are still part of the system\'s vocabulary. ' +
            'Publishing a field whose key exists with another type is refused. Also lists the keys ' +
            'registered on their own (`source: registered`), which no format declares.',
          responses: {
            200: wrapped('The vocabulary, by key.', 'fieldKeys', 'FieldKey', true),
            401: UNAUTHORIZED,
          },
        },
        post: {
          tags: ['schemas'],
          summary: 'Register a data key no format declares',
          description:
            'Needs one of schema.manage, workflow.manage or project.write. For a value a stage asks for ' +
            'or delivers that no request form has, such as a total cost. Without `key` it is made from ' +
            'the name. An existing key with the same type is returned as it is.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name', 'type'],
                  properties: {
                    key: { type: 'string', example: 'costo_total' },
                    name: { type: 'string', example: 'Costo total' },
                    type: { type: 'string', example: 'currency' },
                    note: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            201: wrapped('The key, registered or already there.', 'fieldKey', 'FieldKey'),
            400: errorResponse('A bad name, key or type.', 'Data type "x" does not exist or is inactive.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            409: errorResponse('The key exists with another type.', '"costo_total" already exists as "text" (Costo total); reuse it or pick another name.'),
          },
        },
      },
      '/api/schemas/versions/{versionId}': {
        get: {
          tags: ['schemas'],
          summary: 'One version by its own id',
          description:
            "What a request, project or sheet points at. Carries the schema's code, name " +
            'and active flag beside the fields.',
          parameters: [pathId('versionId', 'schema_versions.id')],
          responses: {
            200: wrapped('The version.', 'version', 'SchemaVersion'),
            400: errorResponse('The id is not a positive integer.', 'Invalid version id.'),
            401: UNAUTHORIZED,
            404: errorResponse('No such version.', 'Schema version not found.'),
          },
        },
      },
      '/api/schemas/{id}/clone': {
        post: {
          tags: ['schemas'],
          summary: 'Start a new schema from an existing one',
          description:
            'Needs schema.manage. RF-SOL-01 templates: a new identity whose version 1 is a ' +
            "copy of the source's latest fields. The seeded starter formats exist to be " +
            'cloned this way.',
          parameters: [pathId('id', 'schemas.id')],
          requestBody: jsonBody('CloneSchemaRequest'),
          responses: {
            201: wrapped('The new schema with its version 1.', 'schema', 'Schema'),
            400: errorResponse('Missing code or name.', 'code is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such source schema.', 'Schema not found.'),
            409: errorResponse('The code is taken.', 'A schema with that code already exists.'),
          },
        },
      },
      '/api/workflows': {
        get: {
          tags: ['workflows'],
          summary: 'List every flow template with a summary of its latest version',
          description: 'Reads are open to any signed-in user. Inactive templates are included.',
          responses: {
            200: wrapped('Every template.', 'workflows', 'Workflow', true),
            401: UNAUTHORIZED,
          },
        },
        post: {
          tags: ['workflows'],
          summary: 'Create a flow template and publish its version 1',
          description:
            'Needs workflow.manage. Template, version, phases and stages are written in one ' +
            'statement. A default person must be an active member of the stage\'s area.',
          requestBody: jsonBody('CreateWorkflowRequest'),
          responses: {
            201: wrapped('The template with its version 1.', 'workflow', 'Workflow'),
            400: errorResponse(
              'A bad payload, an unknown area or a default person outside the area.',
              'Phase 2, stage 1: user 7 is not an active member of Diseño Gráfico.',
            ),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            409: errorResponse('The code is taken.', 'A workflow with that code already exists.'),
          },
        },
      },
      '/api/workflows/{id}': {
        get: {
          tags: ['workflows'],
          summary: 'One flow template with its latest version\'s phases and stages',
          parameters: [pathId('id', 'workflows.id')],
          responses: {
            200: wrapped('The template.', 'workflow', 'Workflow'),
            400: errorResponse('The id is not a positive integer.', 'Invalid workflow id.'),
            401: UNAUTHORIZED,
            404: errorResponse('No such template.', 'Workflow not found.'),
          },
        },
        patch: {
          tags: ['workflows'],
          summary: 'Rename a flow template or flip its active flag',
          description: 'Needs workflow.manage. Reactivation goes through here with `isActive: true`.',
          parameters: [pathId('id', 'workflows.id')],
          requestBody: jsonBody('UpdateWorkflowRequest'),
          responses: {
            200: wrapped('The template after the change.', 'workflow', 'Workflow'),
            400: errorResponse('Nothing valid to update.', 'Nothing to update: send name or isActive.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such template.', 'Workflow not found.'),
          },
        },
        delete: {
          tags: ['workflows'],
          summary: 'Deactivate a flow template',
          description: 'Needs workflow.manage. Its versions stay readable.',
          parameters: [pathId('id', 'workflows.id')],
          responses: {
            200: wrapped('The deactivated template.', 'workflow', 'Workflow'),
            400: errorResponse('The id is not a positive integer.', 'Invalid workflow id.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such template.', 'Workflow not found.'),
            409: errorResponse('The template is already inactive.', 'Workflow is already inactive.'),
          },
        },
      },
      '/api/workflows/{id}/versions': {
        get: {
          tags: ['workflows'],
          summary: 'Every version of a flow template, newest first',
          parameters: [pathId('id', 'workflows.id')],
          responses: {
            200: wrapped('The versions, without content.', 'versions', 'WorkflowVersion', true),
            400: errorResponse('The id is not a positive integer.', 'Invalid workflow id.'),
            401: UNAUTHORIZED,
            404: errorResponse('No such template.', 'Workflow not found.'),
          },
        },
        post: {
          tags: ['workflows'],
          summary: 'Publish the next version of a flow template',
          description:
            'Needs workflow.manage. The body is the whole new content. Earlier versions are ' +
            'immutable (triggers reject any edit), so a project that started from one keeps ' +
            'reading it. Refused on an inactive template.',
          parameters: [pathId('id', 'workflows.id')],
          requestBody: jsonBody('PublishWorkflowVersionRequest'),
          responses: {
            201: wrapped('The new version with its content.', 'version', 'WorkflowVersion'),
            400: errorResponse('A bad payload.', 'Phase 1 has no stages; a phase needs at least one.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such template.', 'Workflow not found.'),
            409: errorResponse(
              'The template is inactive, or another version was published meanwhile.',
              'Cannot publish a version of an inactive workflow.',
            ),
          },
        },
      },
      '/api/workflows/versions/{versionId}': {
        get: {
          tags: ['workflows'],
          summary: 'One version of a flow template by its own id',
          description: "Carries the template's code, name and active flag beside the content.",
          parameters: [pathId('versionId', 'workflow_versions.id')],
          responses: {
            200: wrapped('The version.', 'version', 'WorkflowVersion'),
            400: errorResponse('The id is not a positive integer.', 'Invalid version id.'),
            401: UNAUTHORIZED,
            404: errorResponse('No such version.', 'Workflow version not found.'),
          },
        },
      },
      '/api/workflows/{id}/clone': {
        post: {
          tags: ['workflows'],
          summary: 'Start a new flow template from an existing one',
          description:
            'Needs workflow.manage. A new template whose version 1 copies the source\'s ' +
            'latest version. A default person who is no longer an active member of the ' +
            'stage\'s area is dropped from the copy.',
          parameters: [pathId('id', 'workflows.id')],
          requestBody: jsonBody('CloneWorkflowRequest'),
          responses: {
            201: wrapped('The new template with its version 1.', 'workflow', 'Workflow'),
            400: errorResponse('Missing code or name.', 'code is required.'),
            401: UNAUTHORIZED,
            403: FORBIDDEN,
            404: errorResponse('No such source template.', 'Workflow not found.'),
            409: errorResponse('The code is taken.', 'A workflow with that code already exists.'),
          },
        },
      },
      ...EXTRA_PATHS,
      ...PHOTO_PATHS,
    },
    security: [{ bearerAuth: [] }],
  };
}

export default buildOpenApiDocument;

/** A response wrapping one value under `key`, for values that have no named schema. */
const wrappedInline = (description, key, schema) => ({
  description,
  content: {
    'application/json': {
      schema: { type: 'object', properties: { [key]: schema }, required: [key] },
    },
  },
});

/** A bare JSON array of a named schema, for the few routes that answer without an envelope. */
const bareArray = (description, schema) => ({
  description,
  content: {
    'application/json': {
      schema: { type: 'array', items: { $ref: `#/components/schemas/${schema}` } },
    },
  },
});

const OK_TRUE = wrappedInline('Done.', 'ok', { type: 'boolean', const: true });

const ABSENCE_STATUSES = ['requested', 'approved', 'rejected', 'cancelled', 'taken'];
const PRINT_STATUSES = ['pending', 'in_progress', 'completed', 'cancelled'];
const DATE = { type: 'string', format: 'date', example: '2026-11-20' };
const NULLABLE_DATE = { type: ['string', 'null'], format: 'date' };
const AMOUNT = { type: 'string', pattern: '^\\d{1,6}(\\.\\d{1,2})?$', example: '20' };
const UPLOAD_ID = { name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: 'The uploadId.' };
const BINARY_BODY = { required: true, content: { '*/*': { schema: { type: 'string', format: 'binary' } } } };

/** The schemas the absences, entitlements, print and chunked-upload routes add. */
const EXTRA_SCHEMAS = {
  AbsenceType: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      code: { type: 'string', example: 'vacaciones' },
      label: { type: 'string', example: 'Vacaciones' },
      unit: { type: 'string', enum: ['day', 'hour'] },
      consumesBalance: { type: 'boolean' },
      requiresDocument: { type: 'boolean' },
      isActive: { type: 'boolean' },
    },
  },
  CreateAbsenceTypeRequest: {
    type: 'object',
    properties: {
      code: { type: 'string', pattern: '^[a-z][a-z0-9_]*$', maxLength: 50 },
      label: { type: 'string', maxLength: 200 },
      unit: { type: 'string', enum: ['day', 'hour'] },
      consumesBalance: { type: 'boolean', default: true },
      requiresDocument: { type: 'boolean', default: false },
    },
    required: ['code', 'label', 'unit'],
  },
  UpdateAbsenceTypeRequest: {
    type: 'object',
    description: 'Only the keys sent change, and at least one is required. The code never changes.',
    properties: {
      label: { type: 'string', maxLength: 200 },
      unit: { type: 'string', enum: ['day', 'hour'] },
      consumesBalance: { type: 'boolean' },
      requiresDocument: { type: 'boolean' },
      isActive: { type: 'boolean' },
    },
  },
  Entitlement: {
    type: 'object',
    description: 'What a contract scheme grants of one absence type during a validity period (RF-AUS-04).',
    properties: {
      id: { type: 'integer' },
      contractTypeId: { type: 'integer' },
      absenceTypeId: { type: 'integer' },
      absenceTypeCode: { type: ['string', 'null'] },
      absenceTypeLabel: { type: ['string', 'null'] },
      amount: { type: 'number', example: 20 },
      validFrom: DATE,
      validTo: { ...NULLABLE_DATE, description: 'Null while the period is in force.' },
    },
  },
  SetEntitlementRequest: {
    type: 'object',
    properties: {
      absenceTypeId: { type: 'integer', minimum: 1 },
      amount: { ...AMOUNT, type: ['string', 'null'], description: 'Null ends the cap in force, without a new one.' },
      validFrom: DATE,
    },
    required: ['absenceTypeId', 'amount', 'validFrom'],
  },
  SetBalanceRequest: {
    type: 'object',
    properties: {
      absenceTypeId: { type: 'integer', minimum: 1 },
      cycleStart: { ...DATE, description: 'Any date of the calendar year the balance belongs to.' },
      granted: AMOUNT,
      note: { type: ['string', 'null'], maxLength: 4000, description: 'Why it differs from the cap.' },
    },
    required: ['absenceTypeId', 'cycleStart', 'granted'],
  },
  UpdateEntitlementRequest: {
    type: 'object',
    description: 'Only the keys sent change, and at least one is required.',
    properties: { amount: AMOUNT, validFrom: DATE, validTo: NULLABLE_DATE },
  },
  Balance: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      userId: { type: 'integer' },
      absenceTypeId: { type: 'integer' },
      absenceTypeCode: { type: ['string', 'null'] },
      absenceTypeLabel: { type: ['string', 'null'] },
      cycleStart: DATE,
      cycleEnd: DATE,
      granted: { type: 'number' },
      used: { type: 'number' },
      remaining: { type: 'number' },
      note: { type: ['string', 'null'] },
    },
  },
  Absence: {
    type: 'object',
    description:
      '`reason` and `documentFileId` are null unless the caller holds `absence.read_detail` or ' +
      'the absence is their own (RF-AUS-13).',
    properties: {
      eventId: { type: 'integer' },
      status: { type: 'string', enum: ABSENCE_STATUSES },
      absenceTypeId: { type: 'integer' },
      typeCode: { type: ['string', 'null'] },
      typeLabel: { type: ['string', 'null'] },
      consumesBalance: { type: ['boolean', 'null'] },
      reason: { type: ['string', 'null'] },
      documentFileId: { type: ['integer', 'null'] },
      approvedBy: { type: ['integer', 'null'] },
      approvedAt: { type: ['string', 'null'], format: 'date-time' },
      startsAt: { type: 'string', format: 'date-time' },
      endsAt: { type: 'string', format: 'date-time' },
      allDay: { type: 'boolean' },
      rule: { type: ['string', 'null'] },
      recurrenceUntil: { type: ['string', 'null'], format: 'date-time' },
      userId: { type: 'integer' },
      userName: { type: ['string', 'null'] },
      areaId: { type: ['integer', 'null'] },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },
  UpdateAbsenceRequest: {
    type: 'object',
    description: 'Only the keys sent change, and at least one is required.',
    properties: {
      absenceTypeId: { type: 'integer', minimum: 1 },
      startsAt: { type: 'string', format: 'date-time' },
      endsAt: { type: 'string', format: 'date-time', description: 'Later than startsAt.' },
      reason: { type: 'string', maxLength: 4000 },
    },
  },
  CreateAbsenceRequest: {
    type: 'object',
    description: 'Requesting for someone else needs `absence.request_others`.',
    properties: {
      userId: { type: 'integer', minimum: 1 },
      absenceTypeId: { type: 'integer', minimum: 1 },
      startsAt: { type: 'string', format: 'date-time' },
      endsAt: { type: 'string', format: 'date-time', description: 'Later than startsAt.' },
      reason: { type: 'string', maxLength: 4000 },
    },
    required: ['userId', 'absenceTypeId', 'startsAt', 'endsAt', 'reason'],
  },
  AbsenceStatusRequest: {
    type: 'object',
    description:
      'requested moves to approved, rejected or cancelled, and approved to cancelled or taken. ' +
      'Approval deducts the balance, and cancelling an approved absence restores it (RF-AUS-06).',
    properties: {
      status: { type: 'string', enum: ABSENCE_STATUSES },
      note: { type: 'string', maxLength: 4000 },
      documentFileId: {
        type: 'integer',
        minimum: 1,
        description: 'Only the file already uploaded for this absence; any other is refused.',
      },
    },
    required: ['status'],
  },
  AbsenceStatusEntry: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      eventId: { type: 'integer' },
      status: { type: 'string', enum: ABSENCE_STATUSES },
      changedBy: { type: ['integer', 'null'] },
      changedAt: { type: 'string', format: 'date-time' },
      note: { type: ['string', 'null'] },
    },
  },
  AvailabilityDay: {
    type: 'object',
    description: 'One person away on one day. It never carries the reason (RF-AUS-12).',
    properties: {
      day: DATE,
      user_id: { type: 'integer' },
      user_name: { type: ['string', 'null'] },
      area_id: { type: ['integer', 'null'] },
      area_name: { type: ['string', 'null'] },
    },
  },
  PrintMachine: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      name: { type: 'string', example: 'SORM' },
      isActive: { type: 'boolean' },
    },
  },
  PrintMachineRequest: {
    type: 'object',
    description: 'On create, name is required. On update, every key is optional.',
    properties: { name: { type: 'string', maxLength: 50 }, isActive: { type: 'boolean' } },
  },
  Vehicle: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      name: { type: 'string', example: 'Camioneta' },
      plate: { type: ['string', 'null'], example: 'UAQ-01' },
      isActive: { type: 'boolean' },
    },
  },
  VehicleRequest: {
    type: 'object',
    description: 'On create, name is required. On update, every key is optional.',
    properties: {
      name: { type: 'string', maxLength: 100 },
      plate: { type: ['string', 'null'], maxLength: 20 },
      isActive: { type: 'boolean' },
    },
  },
  VehicleBooking: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      vehicleId: { type: 'integer' },
      vehicleName: { type: 'string' },
      eventId: { type: 'integer', description: 'The calendar event the booking keeps.' },
      kind: { type: 'string', enum: ['delivery', 'pickup'] },
      destination: { type: 'string', example: 'Rectoría' },
      projectId: { type: ['integer', 'null'] },
      projectKey: { type: ['string', 'null'] },
      projectTitle: { type: ['string', 'null'] },
      notes: { type: ['string', 'null'] },
      startsAt: { type: 'string', format: 'date-time' },
      endsAt: { type: 'string', format: 'date-time' },
      bookedBy: { type: 'integer' },
      bookedByName: { type: 'string' },
    },
  },
  VehicleBookingRequest: {
    type: 'object',
    description:
      'On create, vehicleId, kind, destination, startsAt and endsAt are required. On update, every key ' +
      'is optional, and projectId or notes set to null clear them.',
    properties: {
      vehicleId: { type: 'integer' },
      kind: { type: 'string', enum: ['delivery', 'pickup'] },
      destination: { type: 'string', maxLength: 300 },
      projectId: { type: ['integer', 'null'] },
      notes: { type: ['string', 'null'], maxLength: 2000 },
      startsAt: { type: 'string', format: 'date-time' },
      endsAt: { type: 'string', format: 'date-time' },
    },
  },
  Pantone: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      entityName: { type: 'string', example: 'Ingenieria' },
      pantoneCode: { type: 'string', example: '200' },
      hexValue: { type: ['string', 'null'], example: '#d30028' },
      isActive: { type: 'boolean' },
    },
  },
  PantoneRequest: {
    type: 'object',
    description: 'On create, entityName and pantoneCode are required. On update, every key is optional.',
    properties: {
      entityName: { type: 'string', maxLength: 200 },
      pantoneCode: { type: 'string', maxLength: 50 },
      hexValue: { type: 'string', maxLength: 7 },
      isActive: { type: 'boolean' },
    },
  },
  PrintOrder: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      projectId: { type: 'integer' },
      projectKey: { type: ['string', 'null'] },
      projectTitle: { type: ['string', 'null'] },
      projectRequester: { type: ['string', 'null'] },
      projectPriority: { type: 'integer', description: 'Urgency of the project, 0 to 100.' },
      orderNumber: { type: 'string', description: 'Numbered per year.' },
      machineId: { type: 'integer' },
      machineName: { type: ['string', 'null'] },
      status: { type: 'string', enum: PRINT_STATUSES },
      entityName: { type: ['string', 'null'] },
      pantoneCode: { type: ['string', 'null'] },
      pantalla: { type: ['string', 'null'] },
      trabajo: { type: 'string' },
      papelType: { type: ['string', 'null'] },
      papelSize: { type: ['string', 'null'] },
      cantidad: { type: ['integer', 'null'] },
      laminas: { type: ['integer', 'null'] },
      frente: { type: 'boolean' },
      vuelta: { type: 'boolean' },
      corte: { type: ['string', 'null'] },
      folio: { type: ['string', 'null'] },
      paquetesD: { type: ['integer', 'null'] },
      pegado: { type: 'boolean' },
      copiante: { type: 'boolean' },
      notes: { type: ['string', 'null'] },
      createdBy: { type: ['integer', 'null'] },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: ['string', 'null'], format: 'date-time' },
      completedAt: { type: ['string', 'null'], format: 'date-time' },
    },
  },
  PrintOrderRequest: {
    type: 'object',
    description:
      'On create, projectId, machineId and trabajo are required. On update the project stays and ' +
      'the other keys replace what the order holds.',
    properties: {
      projectId: { type: 'integer', minimum: 1 },
      machineId: { type: 'integer', minimum: 1 },
      trabajo: { type: 'string', maxLength: 300 },
      entityName: { type: 'string' },
      pantoneCode: { type: 'string' },
      pantalla: { type: 'string' },
      papelType: { type: 'string' },
      papelSize: { type: 'string' },
      cantidad: { type: 'integer' },
      laminas: { type: 'integer' },
      frente: { type: 'boolean' },
      vuelta: { type: 'boolean' },
      corte: { type: 'string' },
      folio: { type: 'string' },
      paquetesD: { type: 'integer' },
      pegado: { type: 'boolean' },
      copiante: { type: 'boolean' },
      notes: { type: 'string' },
    },
  },
};

const absenceId = pathId('id', 'absences.event_id');
const NO_ABSENCE = errorResponse('No such absence.', 'Absence not found.');
const NO_ORDER = errorResponse('No such order.', 'Orden no encontrada.');
const NO_PANTONE = errorResponse('No such pantone.', 'Pantone no encontrado.');
const NOT_YOUR_UPLOAD = errorResponse("Someone else's upload.", 'Not your upload.');
const NO_UPLOAD = errorResponse('Unknown or expired.', 'Upload not found.');

/** The paths for absences, contract-type entitlements, the print shop and chunked uploads. */
const EXTRA_PATHS = {
  '/api/absences/types': {
    get: {
      tags: ['absences'],
      summary: 'List the absence types',
      description: 'Needs absence.read. Inactive types are included, flagged by isActive.',
      responses: {
        200: wrapped('Every type.', 'types', 'AbsenceType', true),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
      },
    },
    post: {
      tags: ['absences'],
      summary: 'Add an absence type',
      description: 'Needs absence.manage. The catalog is configurable at runtime (RF-AUS-03).',
      requestBody: jsonBody('CreateAbsenceTypeRequest'),
      responses: {
        201: wrapped('The new type.', 'type', 'AbsenceType'),
        400: errorResponse('A missing or malformed field.', 'code must be lowercase letters, digits and underscores.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        409: errorResponse('The code is taken.', 'An absence type with that code already exists.'),
      },
    },
  },
  '/api/absences/types/{id}': {
    patch: {
      tags: ['absences'],
      summary: 'Change an absence type',
      description: 'Needs absence.manage. Absences reference the type, so retire it with isActive false.',
      parameters: [pathId('id', 'absence_types.id')],
      requestBody: jsonBody('UpdateAbsenceTypeRequest'),
      responses: {
        200: wrapped('The type as it is now.', 'type', 'AbsenceType'),
        400: errorResponse('Nothing to change, or a bad field.', 'Nothing to change.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: errorResponse('No such type.', 'Absence type not found.'),
      },
    },
  },
  '/api/absences/availability': {
    get: {
      tags: ['absences'],
      summary: 'Who is away, day by day',
      description:
        'Needs availability.read or absence.read. It reads the absence_availability view, so it carries dates and ' +
        'people but never the reason (RF-AUS-12). Each row is one person away on one day.',
      parameters: [
        { name: 'from', in: 'query', required: true, schema: DATE },
        { name: 'to', in: 'query', required: true, schema: DATE, description: 'Inclusive, and not before from.' },
        { name: 'areaId', in: 'query', schema: { type: 'integer', minimum: 1 } },
        { name: 'userId', in: 'query', schema: { type: 'integer', minimum: 1 } },
      ],
      responses: {
        200: bareArray('The days, ordered by day, area and name.', 'AvailabilityDay'),
        400: errorResponse('A missing or reversed range.', 'to must not be before from.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
      },
    },
  },
  '/api/absences/balances': {
    get: {
      tags: ['absences'],
      summary: "A person's balances, by query",
      description:
        'Needs absence.read, and absence.read_detail for someone else (RF-AUS-13). The same as ' +
        '/api/absences/balances/{id}, with the user in userId.',
      parameters: [{ name: 'userId', in: 'query', required: true, schema: { type: 'integer', minimum: 1 } }],
      responses: {
        200: wrapped('One row per absence type and cycle.', 'balances', 'Balance', true),
        400: errorResponse('No userId.', 'userId is required.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
      },
    },
  },
  '/api/absences/balances/{id}': {
    get: {
      tags: ['absences'],
      summary: "A person's balances",
      description:
        'Needs absence.read, and absence.read_detail for someone else (RF-AUS-13). What each absence type ' +
        'grants the person per cycle, with use and remainder.',
      parameters: [pathId('id', 'users.id')],
      responses: {
        200: wrapped('One row per absence type and cycle.', 'balances', 'Balance', true),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
      },
    },
    put: {
      tags: ['absences'],
      summary: 'Grant one person an amount of their own',
      description:
        'Needs absence.manage and absence.read_detail (RF-AUS-05). Creates the balance or changes what it ' +
        'grants; what was used stays.',
      parameters: [pathId('id', 'users.id')],
      requestBody: jsonBody('SetBalanceRequest'),
      responses: {
        200: wrapped('The balance as it is now.', 'balance', 'Balance'),
        400: errorResponse('A missing or malformed field.', 'granted must be a non-negative amount with at most two decimals.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: errorResponse(
          'No such person, or a type without balance.',
          'No such person, or that type does not draw on a balance.',
        ),
      },
    },
  },
  '/api/absences': {
    get: {
      tags: ['absences'],
      summary: 'List absences',
      description:
        'Needs absence.read. Everyone sees who is away: the approved and taken ones, and their own. Whoever ' +
        'holds absence.approve also sees the requests. The type, the reason and the document come back ' +
        'only to absence.read_detail or to the person the absence belongs to (RF-AUS-13).',
      parameters: [
        { name: 'userId', in: 'query', schema: { type: 'integer', minimum: 1 } },
        { name: 'areaId', in: 'query', schema: { type: 'integer', minimum: 1 } },
        { name: 'status', in: 'query', schema: { type: 'string', enum: ABSENCE_STATUSES } },
        { name: 'absenceTypeId', in: 'query', schema: { type: 'integer', minimum: 1 } },
        { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200 } },
        { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } },
      ],
      responses: {
        200: bareArray('The absences.', 'Absence'),
        400: errorResponse('A bad filter.', 'status must be one of: requested, approved, rejected, cancelled, taken.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
      },
    },
    post: {
      tags: ['absences'],
      summary: 'Request an absence',
      description:
        'Needs absence.write. The absence starts as requested. Going over the balance warns and ' +
        'does not block (RF-AUS-07), and the response then carries `warning`.',
      requestBody: jsonBody('CreateAbsenceRequest'),
      responses: {
        201: {
          description: 'The absence, plus a warning when it exceeds the balance.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  absence: { $ref: '#/components/schemas/Absence' },
                  warning: { type: ['string', 'null'], example: 'Exceeds available balance by 2 day(s).' },
                },
                required: ['absence'],
              },
            },
          },
        },
        400: errorResponse('A missing field, a reversed range, or an inactive type.', 'endsAt must be after startsAt.'),
        401: UNAUTHORIZED,
        403: errorResponse('For someone else, without absence.request_others.', 'You can only request absences for yourself.'),
      },
    },
  },
  '/api/absences/{id}': {
    get: {
      tags: ['absences'],
      summary: 'One absence',
      description: 'Needs absence.read. It hides the reason and the document as the list does (RF-AUS-13).',
      parameters: [absenceId],
      responses: {
        200: wrapped('The absence.', 'absence', 'Absence'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: NO_ABSENCE,
      },
    },
    patch: {
      tags: ['absences'],
      summary: 'Edit a requested absence',
      description:
        'Needs absence.write, and it is your own absence or you hold absence.request_others. ' +
        'Only while it is requested: an approved one has drawn on the balance, so it is cancelled ' +
        'and requested again. The audit log records the dates and the type, never the reason.',
      parameters: [absenceId],
      requestBody: jsonBody('UpdateAbsenceRequest'),
      responses: {
        200: wrapped('The absence as it is now.', 'absence', 'Absence'),
        400: errorResponse('Nothing to change, a reversed range, or an inactive type.', 'Nothing to change.'),
        401: UNAUTHORIZED,
        403: errorResponse("Someone else's absence, without absence.request_others.", 'You can only edit your own absences.'),
        404: NO_ABSENCE,
        409: errorResponse('No longer requested.', 'Only a requested absence can be edited. Cancel it and request it again.'),
      },
    },
    delete: {
      tags: ['absences'],
      summary: 'Withdraw a request',
      description:
        'Needs absence.write. Only while it is requested: it stays, cancelled, with its history (RF-AUS-14). ' +
        'After that, whoever approves cancels it through /status.',
      parameters: [absenceId],
      responses: {
        200: wrappedInline('Withdrawn.', 'deleted', { type: 'boolean', const: true }),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: NO_ABSENCE,
        409: errorResponse('No longer requested.', 'Only a requested absence can be withdrawn.'),
      },
    },
  },
  '/api/absences/{id}/status': {
    post: {
      tags: ['absences'],
      summary: 'Approve, reject, cancel or mark taken',
      description: 'Needs absence.approve. Every move lands in the status history.',
      parameters: [absenceId],
      requestBody: jsonBody('AbsenceStatusRequest'),
      responses: {
        200: wrapped('The absence after the move.', 'absence', 'Absence'),
        400: errorResponse('A move the current status does not allow.', 'Cannot move from approved to rejected.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: NO_ABSENCE,
      },
    },
  },
  '/api/absences/{id}/document': {
    get: {
      tags: ['absences'],
      summary: 'Download the oficio',
      description:
        'Needs absence.read. Only the person the absence belongs to and absence.read_detail (RF-AUS-13).',
      parameters: [absenceId],
      responses: {
        200: { description: 'The file.' },
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: errorResponse('None, or not visible to the caller.', 'That absence has no document.'),
        503: errorResponse('The file store did not answer.', 'File storage is unavailable.'),
      },
    },
    post: {
      tags: ['absences'],
      summary: 'Attach the oficio',
      description:
        'Needs absence.approve. The body is the file itself, streamed, as in a folder upload. ' +
        'The server stores it in the "Oficios de ausencia" folder and links it to the absence.',
      parameters: [absenceId, { name: 'name', in: 'query', required: true, schema: { type: 'string', maxLength: 255 } }],
      requestBody: BINARY_BODY,
      responses: {
        201: wrapped('The stored file.', 'file', 'FileEntry'),
        400: errorResponse('No name.', 'name is required.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: NO_ABSENCE,
        413: errorResponse('Larger than MAX_UPLOAD_BYTES.'),
        503: errorResponse('No oficios folder yet, or the file store did not answer.', 'Absence document folder not configured.'),
      },
    },
  },
  '/api/absences/{id}/history': {
    get: {
      tags: ['absences'],
      summary: "An absence's status history",
      description: 'Needs absence.read. It lives apart from the audit log on purpose (RF-AUS-13).',
      parameters: [absenceId],
      responses: {
        200: wrapped('Oldest first.', 'history', 'AbsenceStatusEntry', true),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
      },
    },
  },
  '/api/contract-types/{id}': {
    delete: {
      tags: ['contract-types'],
      summary: 'Deactivate a contract scheme',
      description:
        'Admin only. The row stays, with the people on it and the caps it granted (RF-AUS-04); it ' +
        'leaves the list. Creating the same name again brings it back.',
      parameters: [pathId('id', 'contract_types.id')],
      responses: {
        200: wrapped('The deactivated scheme.', 'contractType', 'ContractType'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: errorResponse('No active scheme has that id.', 'Contract type not found.'),
      },
    },
  },
  '/api/contract-types/{id}/entitlements': {
    get: {
      tags: ['contract-types'],
      summary: "A scheme's entitlements",
      description: 'Needs absence.read. Every period, the one in force and the closed ones (RF-AUS-04).',
      parameters: [pathId('id', 'contract_types.id')],
      responses: {
        200: wrapped('Every period.', 'entitlements', 'Entitlement', true),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
      },
    },
    post: {
      tags: ['contract-types'],
      summary: 'Set what a scheme grants',
      description:
        'Needs absence.manage. The amount never changes in place: the period in force closes the ' +
        'day before validFrom and a new one opens, so consumed history keeps its cap (RF-AUS-04). ' +
        'A null amount only closes it, and the answer carries a null entitlement.',
      parameters: [pathId('id', 'contract_types.id')],
      requestBody: jsonBody('SetEntitlementRequest'),
      responses: {
        201: wrapped('The new period.', 'entitlement', 'Entitlement'),
        400: errorResponse('A missing or malformed field.', 'amount must be a non-negative amount with at most two decimals.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: errorResponse('A null amount with nothing to end.', 'No open cap on that date.'),
        409: errorResponse('The period overlaps another.', 'Entitlement periods overlap.'),
      },
    },
  },
  '/api/contract-types/{id}/entitlements/{eid}': {
    patch: {
      tags: ['contract-types'],
      summary: 'Correct an entitlement',
      description: 'Needs absence.manage. It fixes a typo before anyone consumes the period. A real change goes through POST.',
      parameters: [pathId('id', 'contract_types.id'), pathId('eid', 'contract_type_entitlements.id')],
      requestBody: jsonBody('UpdateEntitlementRequest'),
      responses: {
        200: wrapped('The entitlement as it is now.', 'entitlement', 'Entitlement'),
        400: errorResponse('Nothing to change, or a bad field.', 'Nothing to change.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: errorResponse('No such entitlement.', 'Entitlement not found.'),
        409: errorResponse('The period overlaps another.', 'Entitlement periods overlap.'),
      },
    },
  },
  '/api/print/machines': {
    get: {
      tags: ['print'],
      summary: 'List the presses',
      description: 'Needs print.read.',
      responses: {
        200: wrapped('Every machine.', 'machines', 'PrintMachine', true),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
      },
    },
    post: {
      tags: ['print'],
      summary: 'Add a press',
      description: 'Needs print.manage. Presses are configurable at runtime (RF-IMP-02).',
      requestBody: jsonBody('PrintMachineRequest'),
      responses: {
        201: wrapped('The new machine.', 'machine', 'PrintMachine'),
        400: errorResponse('No name.', 'name is required.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        409: errorResponse('The name is taken.', 'Ya existe una maquina con ese nombre.'),
      },
    },
  },
  '/api/print/machines/{id}': {
    patch: {
      tags: ['print'],
      summary: 'Rename or retire a press',
      description: 'Needs print.manage. Orders keep referencing the press, so retire it with isActive false.',
      parameters: [pathId('id', 'print_machines.id')],
      requestBody: jsonBody('PrintMachineRequest'),
      responses: {
        200: wrapped('The machine as it is now.', 'machine', 'PrintMachine'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: errorResponse('No such machine.', 'Maquina no encontrada.'),
      },
    },
  },
  '/api/print/pantones': {
    get: {
      tags: ['print'],
      summary: 'List the pantone catalog',
      description: 'Needs print.read.',
      parameters: [{ name: 'entity', in: 'query', schema: { type: 'string' }, description: 'Only this entity.' }],
      responses: {
        200: wrapped('The pantones.', 'pantones', 'Pantone', true),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
      },
    },
    post: {
      tags: ['print'],
      summary: 'Add a pantone',
      description: 'Needs print.manage (RF-IMP-06).',
      requestBody: jsonBody('PantoneRequest'),
      responses: {
        201: wrapped('The new pantone.', 'pantone', 'Pantone'),
        400: errorResponse('A missing field.', 'entityName is required.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        409: errorResponse('That entity already has that code.', 'Ese pantone ya existe para esa entidad.'),
      },
    },
  },
  '/api/print/pantones/lookup': {
    get: {
      tags: ['print'],
      summary: "An entity's pantones, for an order form",
      description: 'Needs print.read. A missing or empty entity returns an empty list.',
      parameters: [{ name: 'entity', in: 'query', schema: { type: 'string' }, description: 'The requester, as the project names it.' }],
      responses: {
        200: wrapped('The matches.', 'pantones', 'Pantone', true),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
      },
    },
  },
  '/api/print/pantones/{id}': {
    patch: {
      tags: ['print'],
      summary: 'Change a pantone',
      description: 'Needs print.manage.',
      parameters: [pathId('id', 'pantone_catalog.id')],
      requestBody: jsonBody('PantoneRequest'),
      responses: {
        200: wrapped('The pantone as it is now.', 'pantone', 'Pantone'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: NO_PANTONE,
      },
    },
    delete: {
      tags: ['print'],
      summary: 'Remove a pantone',
      description: 'Needs print.manage.',
      parameters: [pathId('id', 'pantone_catalog.id')],
      responses: { 200: OK_TRUE, 401: UNAUTHORIZED, 403: FORBIDDEN, 404: NO_PANTONE },
    },
  },
  '/api/print/orders': {
    get: {
      tags: ['print'],
      summary: 'List work orders',
      description: 'Needs print.read.',
      parameters: [
        { name: 'status', in: 'query', schema: { type: 'string', enum: PRINT_STATUSES } },
        { name: 'projectId', in: 'query', schema: { type: 'integer', minimum: 1 } },
      ],
      responses: {
        200: wrapped('The orders.', 'orders', 'PrintOrder', true),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
      },
    },
    post: {
      tags: ['print'],
      summary: 'Create a work order',
      description:
        "Needs print.create. The order takes the year's next number and writes it to the " +
        "project's values, so billing reads it without capturing it again (RF-IMP-08).",
      requestBody: jsonBody('PrintOrderRequest'),
      responses: {
        201: wrapped('The new order.', 'order', 'PrintOrder'),
        400: errorResponse('A missing project, machine or trabajo.', 'trabajo is required.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
      },
    },
  },
  '/api/print/orders/{id}': {
    get: {
      tags: ['print'],
      summary: 'One work order',
      description: 'Needs print.read.',
      parameters: [pathId('id', 'print_orders.id')],
      responses: {
        200: wrapped('The order.', 'order', 'PrintOrder'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: NO_ORDER,
      },
    },
    patch: {
      tags: ['print'],
      summary: 'Change a work order',
      description: 'Needs print.write. A completed or cancelled order no longer changes.',
      parameters: [pathId('id', 'print_orders.id')],
      requestBody: jsonBody('PrintOrderRequest'),
      responses: {
        200: wrapped('The order as it is now.', 'order', 'PrintOrder'),
        400: errorResponse('A finished order.', 'No se puede modificar una orden completada o cancelada.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: NO_ORDER,
      },
    },
    delete: {
      tags: ['print'],
      summary: 'Delete a pending work order',
      description: 'Needs print.write. Only while it is pending. After that, cancel it.',
      parameters: [pathId('id', 'print_orders.id')],
      responses: {
        200: OK_TRUE,
        400: errorResponse('No longer pending.', 'Solo se pueden eliminar ordenes pendientes.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: NO_ORDER,
      },
    },
  },
  '/api/print/orders/{id}/status': {
    post: {
      tags: ['print'],
      summary: 'Move a work order',
      description:
        'Needs print.write. pending moves to in_progress or cancelled, and in_progress to ' +
        'completed or cancelled. Completion stamps completedAt.',
      parameters: [pathId('id', 'print_orders.id')],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: { status: { type: 'string', enum: PRINT_STATUSES } },
              required: ['status'],
            },
          },
        },
      },
      responses: {
        200: wrapped('The order after the move.', 'order', 'PrintOrder'),
        400: errorResponse('A move the current status does not allow.', 'No se puede cambiar de completed a pending.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: NO_ORDER,
      },
    },
  },
  '/api/vehicles': {
    get: {
      tags: ['vehicles'],
      summary: 'List the vehicles',
      description: 'Needs calendar.read.',
      responses: {
        200: wrapped('Every vehicle, active or not.', 'vehicles', 'Vehicle', true),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
      },
    },
    post: {
      tags: ['vehicles'],
      summary: 'Add a vehicle',
      description: 'Needs vehicle.manage. Vehicles are a runtime catalog (RF-CAL-04).',
      requestBody: jsonBody('VehicleRequest'),
      responses: {
        201: wrapped('The new vehicle.', 'vehicle', 'Vehicle'),
        400: errorResponse('No name.', 'name is required.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        409: errorResponse('The name is taken.', 'A vehicle with that name already exists.'),
      },
    },
  },
  '/api/vehicles/{id}': {
    patch: {
      tags: ['vehicles'],
      summary: 'Rename or retire a vehicle',
      description: 'Needs vehicle.manage. Its bookings stay; a retired vehicle takes no new ones.',
      parameters: [pathId('id', 'vehicles.id')],
      requestBody: jsonBody('VehicleRequest'),
      responses: {
        200: wrapped('The vehicle as it is now.', 'vehicle', 'Vehicle'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: errorResponse('No such vehicle.', 'Vehicle not found.'),
        409: errorResponse('The name is taken.', 'A vehicle with that name already exists.'),
      },
    },
  },
  '/api/vehicles/bookings': {
    get: {
      tags: ['vehicles'],
      summary: 'List the bookings in a span',
      description: 'Needs calendar.read. At most 92 days. The calendar also shows each one as kind vehicle.',
      parameters: [
        { name: 'from', in: 'query', required: true, schema: { type: 'string' }, description: 'A date or instant.' },
        { name: 'to', in: 'query', required: true, schema: { type: 'string' }, description: 'A date or instant.' },
        { name: 'vehicleId', in: 'query', schema: { type: 'integer' }, description: 'Only this vehicle.' },
      ],
      responses: {
        200: wrapped('The bookings that touch the span, earliest first.', 'bookings', 'VehicleBooking', true),
        400: errorResponse('A bad span.', 'from and to are required.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
      },
    },
    post: {
      tags: ['vehicles'],
      summary: 'Book a vehicle',
      description: 'Needs vehicle.book. Two bookings of one vehicle never overlap (RF-CAL-04).',
      requestBody: jsonBody('VehicleBookingRequest'),
      responses: {
        201: wrapped('The booking.', 'booking', 'VehicleBooking'),
        400: errorResponse('A bad payload or an inactive vehicle.', 'That vehicle is not active.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        409: errorResponse('The vehicle is taken then.', 'That vehicle is already booked at that time.'),
      },
    },
  },
  '/api/vehicles/bookings/{id}': {
    patch: {
      tags: ['vehicles'],
      summary: 'Change or move a booking',
      description: 'Needs vehicle.book, and to be its booker or coordination.',
      parameters: [pathId('id', 'vehicle_bookings.id')],
      requestBody: jsonBody('VehicleBookingRequest'),
      responses: {
        200: wrapped('The booking as it is now.', 'booking', 'VehicleBooking'),
        400: errorResponse('A bad payload.', 'endsAt must be after startsAt.'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: errorResponse('No such booking.', 'Booking not found.'),
        409: errorResponse('The vehicle is taken then.', 'That vehicle is already booked at that time.'),
      },
    },
    delete: {
      tags: ['vehicles'],
      summary: 'Cancel a booking',
      description: 'Needs vehicle.book, and to be its booker or coordination. Its calendar event goes with it.',
      parameters: [pathId('id', 'vehicle_bookings.id')],
      responses: {
        204: { description: 'Cancelled.' },
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: errorResponse('No such booking.', 'Booking not found.'),
      },
    },
  },
  '/api/documents/folders/{id}/uploads': {
    post: {
      tags: ['documents'],
      summary: 'Start a chunked upload',
      description:
        'For files too large for one request: send the parts in order with PUT, then complete. ' +
        'It needs write access to the folder. An unfinished upload expires after 24 hours.',
      parameters: [pathId('id', 'folders.id')],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                name: { type: 'string', maxLength: 255 },
                mime: { type: ['string', 'null'], maxLength: 255 },
              },
              required: ['name'],
            },
          },
        },
      },
      responses: {
        201: wrappedInline('The id for the calls that follow.', 'uploadId', { type: 'string' }),
        400: errorResponse('A bad name.', 'name cannot contain slashes or control characters, or be . or ..'),
        401: UNAUTHORIZED,
        403: FORBIDDEN,
        404: errorResponse('Missing or deleted.', 'Folder not found.'),
      },
    },
  },
  '/api/documents/uploads/{id}/{partNumber}': {
    put: {
      tags: ['documents'],
      summary: 'Send one part',
      description: "The body is the raw bytes of the part. Parts go in order from 1, and only the upload's starter sends them.",
      parameters: [UPLOAD_ID, { name: 'partNumber', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } }],
      requestBody: BINARY_BODY,
      responses: {
        200: {
          description: 'The part arrived.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { partNumber: { type: 'integer' }, size: { type: 'integer' } },
              },
            },
          },
        },
        400: errorResponse('A bad part number.', 'partNumber must be a positive integer.'),
        401: UNAUTHORIZED,
        403: NOT_YOUR_UPLOAD,
        404: NO_UPLOAD,
        413: errorResponse('The parts so far pass MAX_UPLOAD_BYTES.'),
      },
    },
  },
  '/api/documents/uploads/{id}/complete': {
    post: {
      tags: ['documents'],
      summary: 'Finish a chunked upload',
      description: 'It assembles the parts and stores the file by its SHA-256, as a single upload does.',
      parameters: [UPLOAD_ID],
      responses: {
        201: wrapped('The file.', 'file', 'FileEntry'),
        400: errorResponse('No parts yet.', 'No parts uploaded.'),
        401: UNAUTHORIZED,
        403: NOT_YOUR_UPLOAD,
        404: NO_UPLOAD,
        503: errorResponse('The file store did not answer.', 'File storage is unavailable.'),
      },
    },
  },
  '/api/documents/uploads/{id}': {
    delete: {
      tags: ['documents'],
      summary: 'Abandon a chunked upload',
      description: 'It discards the parts sent so far.',
      parameters: [UPLOAD_ID],
      responses: {
        204: { description: 'Discarded.' },
        401: UNAUTHORIZED,
        403: NOT_YOUR_UPLOAD,
        404: NO_UPLOAD,
      },
    },
  },
};

/** An operation of the photo desk: tagged, authenticated, with the refusals every one shares. */
const photoOp = (summary, description, extra = {}) => ({
  tags: ['photos'],
  summary,
  description,
  ...extra,
  responses: { ...extra.responses, 401: UNAUTHORIZED, 403: FORBIDDEN },
});

const PHOTO_CODE = {
  name: 'code',
  in: 'path',
  required: true,
  schema: { type: 'string' },
  description: 'The 8 characters on the sheet, with or without the dash; O reads as 0 and I or L as 1.',
};

/** An operation of the photo portal: no session, the code in the path. */
const portalOp = (summary, description, extra = {}) => ({
  tags: ['photo portal'],
  summary,
  description,
  security: [],
  ...extra,
  parameters: [PHOTO_CODE, ...(extra.parameters ?? [])],
  responses: {
    ...extra.responses,
    404: errorResponse('No folio has that code.', 'Folio not found.'),
    429: errorResponse('Too many wrong codes from this address.', 'Too many wrong codes from this address; try again in an hour.'),
  },
});

const ANY_OBJECT = { type: 'object' };
const ANY_BODY = { required: true, content: { 'application/json': { schema: ANY_OBJECT } } };
const PHOTO_BINARY = { description: 'The image bytes.', content: { 'image/*': { schema: { type: 'string', format: 'binary' } } } };
const PHOTO_FILE_ID = pathId('fileId', 'photo_files.id');
const GROUP_ID = pathId('id', 'photo_groups.id');
const FOLIO_ID = pathId('id', 'photo_folios.id');
const NO_GROUP = errorResponse('No such group.', 'Group not found.');
const NO_FOLIO = errorResponse('No such folio.', 'Folio not found.');
const one = (description, key) => wrappedInline(description, key, ANY_OBJECT);
const many = (description, key) => wrappedInline(description, key, { type: 'array', items: ANY_OBJECT });

const PHOTO_PATHS = {
  '/api/photos/retention': {
    get: photoOp('How long photos stay downloadable', 'The default copied by each new group.', {
      responses: { 200: one('The setting.', 'retention') },
    }),
    put: photoOp('Change how long photos stay downloadable', 'Needs photo.manage. Groups already created keep theirs.', {
      requestBody: ANY_BODY,
      responses: { 200: one('The setting.', 'retention'), 400: errorResponse('Out of range.', 'days must be between 1 and 3650.') },
    }),
  },
  '/api/photos/packages': {
    get: photoOp('List the price catalog', 'Active and retired packages.', {
      responses: { 200: many('The packages.', 'packages') },
    }),
    post: photoOp('Add a package to the catalog', 'Needs photo.manage. Amounts travel as strings with two decimals.', {
      requestBody: ANY_BODY,
      responses: { 201: one('The package.', 'package'), 400: errorResponse('A bad payload.', 'digitalCount and price are required.') },
    }),
  },
  '/api/photos/packages/{id}': {
    patch: photoOp('Edit or retire a package', 'Needs photo.manage. Paid folios keep what they were sold.', {
      parameters: [pathId('id', 'photo_packages.id')],
      requestBody: ANY_BODY,
      responses: { 200: one('The package.', 'package'), 404: errorResponse('No such package.', 'Package not found.') },
    }),
  },
  '/api/photos/groups': {
    get: photoOp('List the groups', 'Newest event first, with folio counts per status.', {
      responses: { 200: many('The groups.', 'groups') },
    }),
    post: photoOp('Create a group and its folios', 'Needs photo.manage. Generates `size` folios with their codes, and a calendar event.', {
      requestBody: ANY_BODY,
      responses: { 201: one('The group.', 'group'), 409: errorResponse('The code is taken.', 'That name or code is already taken.') },
    }),
  },
  '/api/photos/groups/{id}': {
    get: photoOp('Read a group', 'With the packages it offers and their price today.', {
      parameters: [GROUP_ID],
      responses: { 200: one('The group.', 'group'), 404: NO_GROUP },
    }),
    patch: photoOp('Edit a group', 'Needs photo.manage. A new downloadDays moves the deadline of folios already ready.', {
      parameters: [GROUP_ID],
      requestBody: ANY_BODY,
      responses: { 200: one('The group.', 'group'), 404: NO_GROUP },
    }),
  },
  '/api/photos/groups/{id}/folios': {
    get: photoOp("List a group's folios", 'Without their codes.', {
      parameters: [GROUP_ID],
      responses: { 200: many('The folios.', 'folios'), 404: NO_GROUP },
    }),
    post: photoOp('Add folios to a group', 'Needs photo.manage. Numbered after the last one.', {
      parameters: [GROUP_ID],
      requestBody: ANY_BODY,
      responses: { 201: many('Every folio of the group.', 'folios'), 404: NO_GROUP },
    }),
  },
  '/api/photos/groups/{id}/sheets': {
    get: photoOp("A group's folios with their codes", "Needs photo.manage: the codes are the clients' credentials. For printing the sheets.", {
      parameters: [GROUP_ID],
      responses: { 200: many('The folios.', 'folios'), 404: NO_GROUP },
    }),
  },
  '/api/photos/folios/lookup': {
    get: photoOp('Find the folio of a code', 'What the desk scanner calls. Takes the code or the whole portal link.', {
      parameters: [{ name: 'code', in: 'query', required: true, schema: { type: 'string' } }],
      responses: { 200: one('The folio.', 'folio'), 404: NO_FOLIO },
    }),
  },
  '/api/photos/folios/{id}': {
    get: photoOp('Read a folio', 'With its photos and the packages its group offers.', {
      parameters: [FOLIO_ID],
      responses: { 200: one('The folio.', 'folio'), 404: NO_FOLIO },
    }),
    patch: photoOp("Capture or correct a client's data", 'Needs photo.manage. For sheets filled on paper.', {
      parameters: [FOLIO_ID],
      requestBody: ANY_BODY,
      responses: { 200: one('The folio.', 'folio'), 404: NO_FOLIO },
    }),
  },
  '/api/photos/folios/{id}/payment': {
    post: photoOp('Record the cajas payment', 'Needs photo.manage. Copies the package and its price onto the folio (RF-MIG-04).', {
      parameters: [FOLIO_ID],
      requestBody: ANY_BODY,
      responses: { 200: one('The folio.', 'folio'), 409: errorResponse('Already paid.', 'This folio is already paid.') },
    }),
  },
  '/api/photos/folios/{id}/files': {
    post: photoOp('Upload a photo', 'Needs photo.manage. Raw body; `kind` (proof or final) and `name` in the query. A proof gets a watermarked preview.', {
      parameters: [
        FOLIO_ID,
        { name: 'kind', in: 'query', required: true, schema: { type: 'string', enum: ['proof', 'final'] } },
        { name: 'name', in: 'query', required: true, schema: { type: 'string' } },
      ],
      requestBody: { required: true, content: { 'image/*': { schema: { type: 'string', format: 'binary' } } } },
      responses: { 201: one('The photo.', 'file'), 409: errorResponse('Not paid yet.', 'Photos go to a folio once it is paid.'), 413: errorResponse('Too large.', 'A photo is at most 60 MB.') },
    }),
  },
  '/api/photos/folios/{id}/uploads': {
    post: photoOp('Start a photo upload in parts', 'Needs photo.manage. For a Cloudflare tunnel: send the parts in order with PUT, then complete.', {
      parameters: [FOLIO_ID],
      requestBody: ANY_BODY,
      responses: { 201: wrappedInline('The id for the calls that follow.', 'uploadId', { type: 'string' }), 409: errorResponse('Not paid yet.', 'Photos go to a folio once it is paid.') },
    }),
  },
  '/api/photos/uploads/{uploadId}/{partNumber}': {
    put: photoOp('Send one part of a photo', 'Needs photo.manage. Raw bytes, in order from 1. Every part but the last is at least 5 MB.', {
      parameters: [
        { name: 'uploadId', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'partNumber', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
      ],
      requestBody: { required: true, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } },
      responses: { 200: one('The part received.', 'partNumber'), 400: errorResponse('Out of order.', 'Send part 2 next.'), 404: errorResponse('No such upload.', 'Upload not found.'), 413: errorResponse('Too large.', 'A photo is at most 60 MB.') },
    }),
  },
  '/api/photos/uploads/{uploadId}/complete': {
    post: photoOp('Finish a photo upload in parts', 'Needs photo.manage. Joins the parts, checks the image and makes the preview of a proof.', {
      parameters: [{ name: 'uploadId', in: 'path', required: true, schema: { type: 'string' } }],
      responses: { 201: one('The photo.', 'file'), 400: errorResponse('Not an image.', 'That file is not an image.'), 404: errorResponse('No such upload.', 'Upload not found.') },
    }),
  },
  '/api/photos/uploads/{uploadId}': {
    delete: photoOp('Abandon a photo upload in parts', 'Needs photo.manage. It drops the parts sent so far.', {
      parameters: [{ name: 'uploadId', in: 'path', required: true, schema: { type: 'string' } }],
      responses: { 204: { description: 'Dropped.' }, 404: errorResponse('No such upload.', 'Upload not found.') },
    }),
  },
  '/api/photos/folios/{id}/ready': {
    post: photoOp('Open the download window', "Needs photo.manage. Downloadable for the group's downloadDays from now.", {
      parameters: [FOLIO_ID],
      responses: { 200: one('The folio.', 'folio'), 409: errorResponse('No finals.', 'Upload the edited photos first.') },
    }),
  },
  '/api/photos/folios/{id}/printed': {
    post: photoOp('Mark the prints done', 'Needs photo.manage.', {
      parameters: [FOLIO_ID],
      responses: { 200: one('The folio.', 'folio'), 409: errorResponse('No prints in the package.', "This folio's package has no prints.") },
    }),
  },
  '/api/photos/folios/{id}/delivered': {
    post: photoOp('Mark the prints handed over', 'Needs photo.manage.', {
      parameters: [FOLIO_ID],
      responses: { 200: one('The folio.', 'folio'), 409: errorResponse('Not printed.', 'Mark the prints as printed first.') },
    }),
  },
  '/api/photos/files/{id}/content': {
    get: photoOp('Download a photo as uploaded', 'For staff.', {
      parameters: [pathId('id', 'photo_files.id')],
      responses: { 200: PHOTO_BINARY, 404: errorResponse('No such photo.', 'Photo not found.') },
    }),
  },
  '/api/photos/files/{id}/preview': {
    get: photoOp("A proof's watermarked preview", 'For staff.', {
      parameters: [pathId('id', 'photo_files.id')],
      responses: { 200: PHOTO_BINARY, 404: errorResponse('No preview.', 'Preview not found.') },
    }),
  },
  '/api/photos/files/{id}': {
    delete: photoOp('Delete a photo', 'Needs photo.manage. Its bytes go once nothing else uses them.', {
      parameters: [pathId('id', 'photo_files.id')],
      responses: { 204: { description: 'Deleted.' }, 404: errorResponse('No such photo.', 'Photo not found.') },
    }),
  },
  '/api/photo/{code}': {
    get: portalOp("The client's folio", "Status, own data, packages with today's price, proofs, and finals while downloadable.", {
      responses: { 200: one('The folio.', 'folio') },
    }),
  },
  '/api/photo/{code}/registration': {
    put: portalOp('Fill in own data and pick a package', 'Only before payment; after it, the desk corrects data.', {
      requestBody: ANY_BODY,
      responses: { 200: one('The folio.', 'folio'), 409: errorResponse('Already paid.', 'This folio is already paid; ask the photo desk to change its data.') },
    }),
  },
  '/api/photo/{code}/selection': {
    put: portalOp('Choose photos among the proofs', "At most the package's digital count; `lock: true` sends the choice to editing.", {
      requestBody: ANY_BODY,
      responses: { 200: one('The folio.', 'folio'), 409: errorResponse('Locked or too early.', 'Your selection is already sent.') },
    }),
  },
  '/api/photo/{code}/previews/{fileId}': {
    get: portalOp('A proof preview', 'Watermarked, small: the only version of a proof the client gets.', {
      parameters: [PHOTO_FILE_ID],
      responses: { 200: PHOTO_BINARY },
    }),
  },
  '/api/photo/{code}/thumbnails/{fileId}': {
    get: portalOp('A thumbnail of an edited photo', 'A small JPEG for the list of downloads, while the window is open. It is not a download and is not logged.', {
      parameters: [PHOTO_FILE_ID],
      responses: { 200: PHOTO_BINARY, 409: errorResponse('Window closed.', 'The download period for these photos has ended.') },
    }),
  },
  '/api/photo/{code}/files/{fileId}': {
    get: portalOp('Download an edited photo', 'Only while the download window is open. Each download is logged.', {
      parameters: [PHOTO_FILE_ID],
      responses: { 200: PHOTO_BINARY, 409: errorResponse('Window closed.', 'The download period for these photos has ended.') },
    }),
  },
};
