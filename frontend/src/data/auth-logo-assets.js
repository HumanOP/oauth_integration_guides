import spotifyLogo from '../assets/integrations/spotify.svg?url';

export const authLogoAssets = {
  slack: 'https://logos.composio.dev/api/slack',
  notion: 'https://logos.composio.dev/api/notion',
  linear: 'https://logos.composio.dev/api/linear',
  hubspot: 'https://logos.composio.dev/api/hubspot',
  stripe: 'https://logos.composio.dev/api/stripe',
  canva: 'https://logos.composio.dev/api/canva',
  linkedin: 'https://logos.composio.dev/api/linkedin',
  twitter: 'https://logos.composio.dev/api/twitter',
  x: 'https://logos.composio.dev/api/twitter',
  'x (twitter)': 'https://logos.composio.dev/api/twitter',
  facebook: 'https://logos.composio.dev/api/facebook',
  spotify: spotifyLogo,
};

// The Composio LinkedIn asset has extra transparent space around its square mark.
// Compensate for that source canvas so its visible artwork follows the shared 4px inset.
export const authLogoVariants = {
  linkedin: 'tight-canvas',
};

export function getAuthLogo(provider) {
  return authLogoAssets[provider.trim().toLowerCase()] || null;
}

export function getAuthLogoVariant(provider) {
  return authLogoVariants[provider.trim().toLowerCase()] || '';
}
