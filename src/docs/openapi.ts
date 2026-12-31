export function buildOpenApiSpec(serverUrl = '/') {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Code To Couture — Order Management API',
      version: '1.0.0',
      description:
        'Simplified Order Management REST API built for the Code To Couture Backend Developer technical assignment (BE-CTC-2026). Write operations require an `X-API-Key` header and are rate-limited. Order creation supports `Idempotency-Key` for safe retries.',
      contact: {
        name: 'Order API Support',
        url: 'https://www.codetocouture.com',
      },
    },
    servers: [
      {
        url: serverUrl,
        description: 'Current server',
      },
    ],
    tags: [
      { name: 'Health', description: 'Service and database health checks' },
      { name: 'Orders', description: 'Create, read, update, and cancel orders' },
    ],
    components: {
      securitySchemes: {
        ApiKeyAuth: {
          type: 'apiKey',
          in: 'header',
          name: 'X-API-Key',
          description: 'API key protecting all write endpoints (POST, PATCH).',
        },
      },
      schemas: {
        OrderStatus: {
          type: 'string',
          enum: ['pending', 'paid', 'shipped', 'cancelled'],
        },
        Customer: {
          type: 'object',
          required: ['name', 'email'],
          properties: {
            name: { type: 'string', example: 'Aarav Sharma' },
            email: { type: 'string', format: 'email', example: 'aarav.sharma@example.com' },
            phone: { type: 'string', example: '+91-9876543210' },
            shippingAddress: {
              type: 'string',
              example: '2nd Floor, Kehar Singh Estate, Saidulajab, New Delhi 110030',
            },
          },
        },
        LineItemInput: {
          type: 'object',
          required: ['product', 'quantity', 'price'],
          properties: {
            product: { type: 'string', example: 'Handwoven Silk Kurta - Ivory' },
            quantity: { type: 'integer', minimum: 1, maximum: 10000, example: 2 },
            price: { type: 'number', exclusiveMinimum: 0, example: 4999.5 },
          },
        },
        LineItem: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            product: { type: 'string', example: 'Handwoven Silk Kurta - Ivory' },
            quantity: { type: 'integer', example: 2 },
            price: { type: 'number', example: 4999.5 },
            subtotal: { type: 'number', example: 9999 },
          },
        },
        Order: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid', example: '7c9e6679-7425-40de-944b-e07fc1f90ae7' },
            customer: { $ref: '#/components/schemas/Customer' },
            items: {
              type: 'array',
              items: { $ref: '#/components/schemas/LineItem' },
            },
            status: { $ref: '#/components/schemas/OrderStatus' },
            currency: { type: 'string', example: 'INR' },
            totalAmount: { type: 'number', example: 9999 },
            totalItems: { type: 'integer', example: 2 },
            notes: { type: ['string', 'null'], example: 'Gift wrap requested' },
            cancelReason: { type: ['string', 'null'], example: null },
            cancelledAt: { type: ['string', 'null'], format: 'date-time', example: null },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        CreateOrderRequest: {
          type: 'object',
          required: ['customer', 'items'],
          properties: {
            customer: { $ref: '#/components/schemas/Customer' },
            items: {
              type: 'array',
              minItems: 1,
              maxItems: 100,
              items: { $ref: '#/components/schemas/LineItemInput' },
            },
            currency: { type: 'string', default: 'INR', example: 'INR' },
            notes: { type: 'string', example: 'Gift wrap requested' },
          },
        },
        UpdateOrderRequest: {
          type: 'object',
          properties: {
            customer: { $ref: '#/components/schemas/Customer' },
            items: {
              type: 'array',
              minItems: 1,
              items: { $ref: '#/components/schemas/LineItemInput' },
            },
            status: { $ref: '#/components/schemas/OrderStatus' },
            notes: { type: ['string', 'null'], example: 'Updated delivery note' },
          },
        },
        CancelOrderRequest: {
          type: 'object',
          properties: {
            reason: { type: 'string', example: 'Customer changed size preference' },
          },
        },
        ErrorResponse: {
          type: 'object',
          properties: {
            error: {
              type: 'object',
              properties: {
                code: { type: 'string', example: 'VALIDATION_ERROR' },
                message: { type: 'string', example: 'Request validation failed.' },
                details: {},
                requestId: { type: 'string', format: 'uuid' },
              },
            },
          },
        },
      },
      responses: {
        BadRequest: {
          description: 'Validation error or malformed JSON',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
        },
        Unauthorized: {
          description: 'Missing or invalid X-API-Key header',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
        },
        NotFound: {
          description: 'Order not found',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
        },
        Conflict: {
          description: 'Invalid status transition, non-editable order, or idempotency key payload mismatch',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
        },
        RateLimited: {
          description: 'Write rate limit exceeded',
          headers: {
            'Retry-After': { schema: { type: 'integer' }, description: 'Seconds to wait before retrying' },
            'X-RateLimit-Limit': { schema: { type: 'integer' } },
            'X-RateLimit-Remaining': { schema: { type: 'integer' } },
            'X-RateLimit-Reset': { schema: { type: 'integer' } },
          },
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
        },
      },
    },
    paths: {
      '/health': {
        get: {
          tags: ['Health'],
          summary: 'Health check',
          responses: {
            '200': {
              description: 'Service is healthy and database is reachable',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      status: { type: 'string', example: 'ok' },
                      database: { type: 'string', example: 'connected' },
                      uptimeSeconds: { type: 'integer', example: 120 },
                      timestamp: { type: 'string', format: 'date-time' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/api/v1/orders': {
        post: {
          tags: ['Orders'],
          summary: 'Create a new order',
          description:
            'Creates an order in `pending` status and computes line subtotals & totals server-side using integer minor units. Supply `Idempotency-Key` to prevent duplicates on retry.',
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: false,
              schema: { type: 'string', maxLength: 128 },
              description: 'Optional unique key for idempotent order creation (valid for 24 hours).',
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CreateOrderRequest' },
              },
            },
          },
          responses: {
            '201': {
              description: 'Order created (or replayed when matching Idempotency-Key is supplied)',
              headers: {
                'Idempotency-Replayed': {
                  schema: { type: 'string', enum: ['true'] },
                  description: 'Present when response was replayed from an earlier idempotent request.',
                },
              },
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/Order' } },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '409': { $ref: '#/components/responses/Conflict' },
            '429': { $ref: '#/components/responses/RateLimited' },
          },
        },
        get: {
          tags: ['Orders'],
          summary: 'List orders',
          parameters: [
            { name: 'status', in: 'query', schema: { $ref: '#/components/schemas/OrderStatus' } },
            { name: 'email', in: 'query', schema: { type: 'string', format: 'email' } },
            { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
          ],
          responses: {
            '200': {
              description: 'Paginated list of orders',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      data: { type: 'array', items: { $ref: '#/components/schemas/Order' } },
                      pagination: {
                        type: 'object',
                        properties: {
                          page: { type: 'integer' },
                          limit: { type: 'integer' },
                          total: { type: 'integer' },
                          totalPages: { type: 'integer' },
                        },
                      },
                    },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/BadRequest' },
          },
        },
      },
      '/api/v1/orders/{id}': {
        get: {
          tags: ['Orders'],
          summary: 'Get an order by ID',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: {
            '200': {
              description: 'Order found',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/Order' } },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
        patch: {
          tags: ['Orders'],
          summary: 'Update an order',
          description:
            'Updates status (enforcing valid transitions: `pending -> paid -> shipped`, or cancelling from `pending`/`paid`), notes, or customer/items (only allowed while `pending`).',
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UpdateOrderRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Order updated',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/Order' } },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '404': { $ref: '#/components/responses/NotFound' },
            '409': { $ref: '#/components/responses/Conflict' },
            '429': { $ref: '#/components/responses/RateLimited' },
          },
        },
      },
      '/api/v1/orders/{id}/cancel': {
        post: {
          tags: ['Orders'],
          summary: 'Cancel an order',
          description: 'Transitions a `pending` or `paid` order to `cancelled` with an optional reason.',
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CancelOrderRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Order cancelled',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/Order' } },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/BadRequest' },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '404': { $ref: '#/components/responses/NotFound' },
            '409': { $ref: '#/components/responses/Conflict' },
            '429': { $ref: '#/components/responses/RateLimited' },
          },
        },
      },
    },
  };
}
