import { Router } from "express";
import swaggerUi from "swagger-ui-express";

export const openApiSpec = {
  openapi: "3.0.3",
  info: {
    title: "Inventory Api",
    version: "v1.0",
    description: "Inventory API Documentation (Express + TypeScript + MySQL)",
  },
  components: {
    securitySchemes: {
      TokenAuth: {
        type: "apiKey",
        in: "header",
        name: "Authorization",
        description: "Format: Token <auth_token>",
      },
    },
  },
  security: [{ TokenAuth: [] }],
  paths: {
    "/api/v1/users/": { post: { summary: "Register user", security: [] }, get: { summary: "List users" } },
    "/api/v1/token/login/": { post: { summary: "Obtain auth token", security: [] } },
    "/api/v1/token/logout/": { post: { summary: "Revoke auth token" } },
    "/api/v1/all-items/": { get: { summary: "List all legacy items" } },
    "/api/v1/all-suppliers/": { get: { summary: "List all legacy suppliers" } },
    "/api/v1/add-to-inventory/": { post: { summary: "Create legacy item" } },
    "/api/v1/add-supplier/": { post: { summary: "Create legacy supplier" } },
    "/api/v1/items/{item_slug}/": {
      get: { summary: "Retrieve legacy item by slug" },
      put: { summary: "Update legacy item by slug (202)" },
      delete: { summary: "Delete legacy item by slug" },
    },
    "/api/v1/supply/{supplier_slug}/": {
      get: { summary: "Retrieve legacy supplier by slug" },
      put: { summary: "Update legacy supplier by slug (202)" },
    },
    "/api/v2/operations/organizations/": { get: { summary: "List user organization memberships" } },
    "/api/v2/operations/locations/": { get: { summary: "List accessible branches" } },
    "/api/v2/operations/products/": { get: { summary: "List products" }, post: { summary: "Create product" } },
    "/api/v2/operations/categories/": { get: { summary: "List categories" }, post: { summary: "Create category" } },
    "/api/v2/operations/units/": { get: { summary: "List units" }, post: { summary: "Create unit" } },
    "/api/v2/operations/suppliers/": { get: { summary: "List suppliers" }, post: { summary: "Create supplier" } },
    "/api/v2/operations/stock/": { get: { summary: "List stock balances" } },
    "/api/v2/operations/movements/": { get: { summary: "List stock movements" } },
    "/api/v2/operations/sales/": { get: { summary: "List sales" }, post: { summary: "Create draft sale" } },
    "/api/v2/operations/sales/{id}/complete/": { post: { summary: "Complete sale and deduct stock" } },
    "/api/v2/operations/purchase-orders/": { get: { summary: "List POs" }, post: { summary: "Create PO" } },
    "/api/v2/operations/purchase-orders/{id}/approve/": { post: { summary: "Approve PO" } },
    "/api/v2/operations/purchase-orders/{id}/receive/": { post: { summary: "Receive PO (idempotent)" } },
    "/api/v2/operations/purchase-orders/{id}/cancel/": { post: { summary: "Cancel PO" } },
    "/api/v2/operations/purchase-receipts/": { get: { summary: "List purchase receipts" } },
    "/api/v2/operations/transfers/": { get: { summary: "List transfers" }, post: { summary: "Request transfer" } },
    "/api/v2/operations/transfers/{id}/approve/": { post: { summary: "Approve transfer" } },
    "/api/v2/operations/transfers/{id}/reject/": { post: { summary: "Reject transfer" } },
    "/api/v2/operations/transfers/{id}/cancel/": { post: { summary: "Cancel transfer" } },
    "/api/v2/operations/transfers/{id}/dispatch/": { post: { summary: "Dispatch transfer" } },
    "/api/v2/operations/transfers/{id}/receive/": { post: { summary: "Receive transfer" } },
    "/api/v2/operations/adjustments/": { get: { summary: "List adjustments" }, post: { summary: "Request adjustment" } },
    "/api/v2/operations/adjustments/{id}/approve/": { post: { summary: "Approve adjustment" } },
    "/api/v2/operations/adjustments/{id}/reject/": { post: { summary: "Reject adjustment" } },
    "/api/v2/operations/opening-stock-imports/": { get: { summary: "List opening imports" }, post: { summary: "Import opening stock (JSON/CSV)" } },
  },
};

export function createDocsRouter(): Router {
  const router = Router();
  router.get("/openapi.json", (_req, res) => res.json(openApiSpec));
  router.use("/swagger", swaggerUi.serve, swaggerUi.setup(openApiSpec));
  router.get("/redoc", (_req, res) => {
    res.type("html").send(`<!DOCTYPE html>
<html>
  <head>
    <title>Inventory API ReDoc</title>
    <meta charset="utf-8" />
    <script src="https://cdn.redoc.ly/redoc/latest/bundles/redoc.standalone.js"></script>
  </head>
  <body>
    <redoc spec-url="/api/v1/openapi.json"></redoc>
  </body>
</html>`);
  });
  return router;
}
