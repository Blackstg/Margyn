/** @type {import('next').NextConfig} */
const nextConfig = {
  async redirects() {
    return [
      // Catch OAuth params sent to root URL and forward to callback
      {
        source: '/',
        has: [{ type: 'query', key: 'code' }],
        destination: '/api/shopify/oauth/callback',
        permanent: false,
      },
      // Suivi Bowa = /tracking (livraison par nos tournées, API /api/tracking) ;
      // /tracking/[brand] ne gère que Krom/Moom (17Track). Des liens /tracking/bowa
      // circulent → « Brand non supportée ». Les paramètres ?order=&email= sont conservés.
      { source: '/tracking/:b((?:[Bb][Oo][Ww][Aa]))', destination: '/tracking', permanent: false },
      // Legacy URL redirects (301)
      { source: '/reconciliation-stock', destination: '/stock',    permanent: true },
      { source: '/reconciliation-stock/:path*', destination: '/stock/:path*', permanent: true },
      { source: '/factures-logisticien', destination: '/invoices', permanent: true },
      { source: '/factures-logisticien/:path*', destination: '/invoices/:path*', permanent: true },
      { source: '/reapprovisionnement',  destination: '/reorder',  permanent: true },
      { source: '/reapprovisionnement/:path*', destination: '/reorder/:path*', permanent: true },
      { source: '/produits',             destination: '/products', permanent: true },
      { source: '/produits/:path*',      destination: '/products/:path*', permanent: true },
    ]
  },
}

module.exports = nextConfig
