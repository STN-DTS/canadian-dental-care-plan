export const adobeAnalyticsCSP = {
  connectSrc: 'https://*.demdex.net https://cm.everesttech.net https://assets.adobedtm.com https://*.omtrdc.net',
  frameSrc: 'https://*.demdex.net',
  imgSrc: 'https://*.demdex.net https://cm.everesttech.net https://assets.adobedtm.com https://*.omtrdc.net',
  scriptSrc: 'https://code.jquery.com https://*.demdex.net https://cm.everesttech.net https://assets.adobedtm.com',
};

export function generateContentSecurityPolicy(nonce: string) {
  return [
    `default-src 'none'`,
    `connect-src 'self' ${adobeAnalyticsCSP.connectSrc}`,
    `frame-src 'self' ${adobeAnalyticsCSP.frameSrc}`,
    `img-src 'self' data: ${adobeAnalyticsCSP.imgSrc}`,
    `script-src 'self' 'unsafe-inline' ${adobeAnalyticsCSP.scriptSrc}`,
  ].join('; ');
}
