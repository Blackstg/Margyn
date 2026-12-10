// Identifiants Shopify par marque pour le module Factures logisticien.
// SHOPIFY_<BRAND>_SHOP / SHOPIFY_<BRAND>_ACCESS_TOKEN (moom, krom, bowa, yone…).
export function shopifyCreds(brand: string): { shop: string; token: string } {
  const B = brand.toUpperCase().replace(/[^A-Z0-9]/g, '')
  return {
    shop: process.env[`SHOPIFY_${B}_SHOP`] ?? '',
    token: process.env[`SHOPIFY_${B}_ACCESS_TOKEN`] ?? '',
  }
}
