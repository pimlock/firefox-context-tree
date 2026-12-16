import script from '../../../scripts/install.sh?raw';

export function GET() {
  return new Response(script);
}
