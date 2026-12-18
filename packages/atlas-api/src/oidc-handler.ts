// Serves the pages the browser shows after the Atlas login redirects back to the plugin's local
// server, the same pages that devtools-connect serves for OIDC logins to clusters.

import type { RedirectServerRequestInfo } from '@mongodb-js/oidc-plugin';
import {
  getStaticPage,
  HttpServerPage,
} from '@mongodb-js/oidc-http-server-pages';

export type ProductInfo = {
  productName: string;
  productDocsLink: string;
};

export function oidcServerRequestHandler(
  { productName, productDocsLink }: ProductInfo,
  info: RedirectServerRequestInfo
): void {
  const { res, result, status } = info;
  res.statusCode = status;

  if (result === 'redirecting') {
    res.setHeader('Location', info.location);
    res.end();
    return;
  }

  // The pages are static and must not rely on external resources, which this enforces.
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'unsafe-inline'"
  );
  res.setHeader('Content-Type', 'text/html; charset=utf-8');

  switch (result) {
    case 'accepted':
      res.end(
        getStaticPage(HttpServerPage.OIDCAcceptedPage, {
          productDocsLink,
          productName,
        })
      );
      break;
    case 'rejected':
      res.end(
        getStaticPage(HttpServerPage.OIDCErrorPage, {
          productDocsLink,
          productName,
          error: info.error,
          errorDescription: info.errorDescription,
          errorURI: info.errorURI,
        })
      );
      break;
    default:
      res.end(
        getStaticPage(HttpServerPage.OIDCNotFoundPage, {
          productDocsLink,
          productName,
        })
      );
      break;
  }
}
