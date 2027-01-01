import { TraefikResource } from './model';

/** Labels of one Compose service, with their keys in lower case. */
export type ServiceLabels = ReadonlyArray<readonly [key: string, value: string]>;

// Each container adds its own server, so these may differ between the services that share a router.
const SERVER_OPTION = /^loadbalancer\.server\./;

/**
 * Whether every service that defines the router gives it the same configuration. Traefik merges those
 * routers into one, and drops them when they differ.
 */
export function isReplicatedRouter({ protocol, name, properties }: TraefikResource, services: readonly ServiceLabels[]): boolean {
  const router = `traefik.${protocol}.routers.${name.toLowerCase()}.`;
  const owners = services.filter((labels) => labels.some(([key]) => key === `${router}rule`));
  const definitions = owners.map((labels) => labels.filter(([key]) => key === `${router}rule`).length);
  if (definitions.some((count) => count > 1) || owners.length < (properties.get('rule')?.length ?? 0)) return false;
  const [first, ...others] = owners;
  const service = serviceOf(first, protocol, router);
  if (!service) return false;
  return others.every((labels) => serviceOf(labels, protocol, router) === service
    && sameFields(fields(first, router), fields(labels, router))
    && [`services.${service}`, ...middlewaresOf(first, router)].every((resource) => {
      const [left, right] = [first, labels].map((owner) => fields(owner, `traefik.${protocol}.${resource}.`));
      return left.size === 0 || right.size === 0 || sameFields(left, right);
    }));
}

/** Without a service of its own, a router gets the only one in its labels, or else one named after the Compose service. */
function serviceOf(labels: ServiceLabels, protocol: string, router: string): string | undefined {
  const explicit = fields(labels, router).get('service');
  if (explicit) return explicit.toLowerCase();
  const prefix = `traefik.${protocol}.services.`;
  const names = new Set(labels.filter(([key]) => key.startsWith(prefix)).map(([key]) => key.slice(prefix.length).split('.')[0]));
  return names.size === 1 ? [...names][0] : undefined;
}

function middlewaresOf(labels: ServiceLabels, router: string): string[] {
  return (fields(labels, router).get('middlewares') ?? '').split(',').map((name) => `middlewares.${name.trim().toLowerCase()}`);
}

function fields(labels: ServiceLabels, prefix: string): Map<string, string> {
  return new Map(labels.filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key.slice(prefix.length), value]));
}

function sameFields(left: Map<string, string>, right: Map<string, string>): boolean {
  return [...new Set([...left.keys(), ...right.keys()])].every((field) => SERVER_OPTION.test(field) || left.get(field) === right.get(field));
}
