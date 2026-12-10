import type { BrandSupport } from '../../db/types';
import { db } from '../../db/schema';

export const BRAND_CATALOG_VERSION = '2026.12.1';

/**
 * Seeded High-Value India Brand Support & Nodal Officer Catalog (Appendix A).
 * Includes Last Verified dates and official domain fallback search URLs.
 */
export const SEEDED_BRAND_CATALOG: BrandSupport[] = [
  {
    brandId: 'lg',
    displayName: 'LG India',
    category: 'major_appliance',
    aliases: ['lg', 'lg electronics', 'lg india'],
    tollFreeNumber: '18003159999',
    whatsappSupportUrl: 'https://wa.me/919711709999',
    serviceLocatorUrl: 'https://www.lg.com/in/support/locate-repair-center',
    nodalOfficerEmail: 'serviceindia@lge.com',
    grievancePortalUrl: 'https://www.lg.com/in/support/email',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
  {
    brandId: 'samsung',
    displayName: 'Samsung India',
    category: 'mobile_laptop',
    aliases: ['samsung', 'samsung india', 'galaxy'],
    tollFreeNumber: '1800407267864',
    whatsappSupportUrl: 'https://wa.me/91180057267864',
    serviceLocatorUrl: 'https://www.samsung.com/in/support/service-center/',
    nodalOfficerEmail: 'support.india@samsung.com',
    grievancePortalUrl: 'https://www.samsung.com/in/support/email-the-ceo/',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
  {
    brandId: 'apple',
    displayName: 'Apple India',
    category: 'mobile_laptop',
    aliases: ['apple', 'iphone', 'macbook', 'ipad', 'apple india'],
    tollFreeNumber: '0008000401966',
    serviceLocatorUrl: 'https://locate.apple.com/in/en/',
    nodalOfficerEmail: 'india_support@apple.com',
    grievancePortalUrl: 'https://support.apple.com/en-in',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
  {
    brandId: 'voltas',
    displayName: 'Voltas',
    category: 'major_appliance',
    aliases: ['voltas', 'voltas beko'],
    tollFreeNumber: '18605994555',
    whatsappSupportUrl: 'https://wa.me/919650694555',
    serviceLocatorUrl: 'https://www.voltas.com/pages/service-locator',
    nodalOfficerEmail: 'vcare@voltas.com',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
  {
    brandId: 'daikin',
    displayName: 'Daikin India',
    category: 'major_appliance',
    aliases: ['daikin', 'daikin india'],
    tollFreeNumber: '18601803900',
    serviceLocatorUrl: 'https://www.daikinindia.com/service-support',
    nodalOfficerEmail: 'customercare@daikinindia.com',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
  {
    brandId: 'whirlpool',
    displayName: 'Whirlpool India',
    category: 'major_appliance',
    aliases: ['whirlpool'],
    tollFreeNumber: '18002081800',
    serviceLocatorUrl: 'https://www.whirlpoolindia.com/service-support',
    nodalOfficerEmail: 'helpdeskindia@whirlpool.com',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
  {
    brandId: 'bosch',
    displayName: 'Bosch Home Appliances',
    category: 'major_appliance',
    aliases: ['bosch', 'bsh'],
    tollFreeNumber: '18002661880',
    serviceLocatorUrl: 'https://www.bosch-home.in/service',
    nodalOfficerEmail: 'service.in@bosch-home.com',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
  {
    brandId: 'ifb',
    displayName: 'IFB Appliances',
    category: 'major_appliance',
    aliases: ['ifb'],
    tollFreeNumber: '08045845678',
    serviceLocatorUrl: 'https://www.ifbappliances.com/service-support',
    nodalOfficerEmail: 'customerservice@ifbglobal.com',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
  {
    brandId: 'oneplus',
    displayName: 'OnePlus India',
    category: 'mobile_laptop',
    aliases: ['oneplus', 'one plus'],
    tollFreeNumber: '18001028411',
    serviceLocatorUrl: 'https://www.oneplus.in/support/service-center',
    nodalOfficerEmail: 'onepluscare@oneplus.com',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
  {
    brandId: 'xiaomi',
    displayName: 'Xiaomi / Redmi India',
    category: 'mobile_laptop',
    aliases: ['xiaomi', 'redmi', 'mi', 'poco'],
    tollFreeNumber: '18001036286',
    serviceLocatorUrl: 'https://www.mi.com/in/service/repair/',
    nodalOfficerEmail: 'service.in@xiaomi.com',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
  {
    brandId: 'kent',
    displayName: 'Kent RO',
    category: 'water_purifier_kitchen',
    aliases: ['kent', 'kent ro'],
    tollFreeNumber: '9278912345',
    serviceLocatorUrl: 'https://www.kent.co.in/service-center',
    nodalOfficerEmail: 'service@kent.co.in',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
  {
    brandId: 'aquaguard',
    displayName: 'Aquaguard (Eureka Forbes)',
    category: 'water_purifier_kitchen',
    aliases: ['aquaguard', 'eureka forbes'],
    tollFreeNumber: '18602661177',
    serviceLocatorUrl: 'https://www.eurekaforbes.com/customer-service',
    nodalOfficerEmail: 'deepak.sharma@eurekaforbes.com',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
  {
    brandId: 'luminous',
    displayName: 'Luminous Power',
    category: 'power_backup_audio',
    aliases: ['luminous'],
    tollFreeNumber: '18001033039',
    serviceLocatorUrl: 'https://www.luminousindia.com/support',
    nodalOfficerEmail: 'care@luminousindia.com',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
  {
    brandId: 'exide',
    displayName: 'Exide Industries',
    category: 'power_backup_audio',
    aliases: ['exide'],
    tollFreeNumber: '18001035454',
    serviceLocatorUrl: 'https://www.exidecare.com/',
    nodalOfficerEmail: 'exidecare@exide.co.in',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
  {
    brandId: 'honda',
    displayName: 'Honda 2Wheelers / Cars India',
    category: 'vehicle',
    aliases: ['honda', 'activa'],
    tollFreeNumber: '18001033434',
    serviceLocatorUrl: 'https://www.honda2wheelersindia.com/network/dealer-locator',
    nodalOfficerEmail: 'customercare@honda2wheelersindia.com',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
  {
    brandId: 'ather',
    displayName: 'Ather Energy',
    category: 'vehicle',
    aliases: ['ather'],
    tollFreeNumber: '18001035998',
    serviceLocatorUrl: 'https://www.atherenergy.com/experience-centers',
    nodalOfficerEmail: 'customercare@atherenergy.com',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
  {
    brandId: 'wakefit',
    displayName: 'Wakefit',
    category: 'furniture_mattress',
    aliases: ['wakefit'],
    tollFreeNumber: '08068426500',
    serviceLocatorUrl: 'https://www.wakefit.co/contact-us',
    nodalOfficerEmail: 'support@wakefit.co',
    verifiedAt: '2026-12-01',
    version: BRAND_CATALOG_VERSION,
  },
];

let remoteCatalogOverrides: BrandSupport[] = [];

export function getActiveBrandCatalog(): BrandSupport[] {
  if (remoteCatalogOverrides.length === 0) return SEEDED_BRAND_CATALOG;
  const merged = new Map<string, BrandSupport>();
  for (const item of SEEDED_BRAND_CATALOG) {
    merged.set(item.brandId, item);
  }
  for (const override of remoteCatalogOverrides) {
    merged.set(override.brandId, override);
  }
  return Array.from(merged.values());
}

export async function applyRemoteBrandCatalogOverrides(entries: BrandSupport[]): Promise<void> {
  remoteCatalogOverrides = entries;
  if (entries.length > 0) {
    await db.brandSupport.bulkPut(entries);
  }
}

export async function ensureBrandCatalogSeeded(): Promise<void> {
  const count = await db.brandSupport.count();
  if (count === 0) {
    await db.brandSupport.bulkPut(SEEDED_BRAND_CATALOG);
  }
  if (remoteCatalogOverrides.length > 0) {
    await db.brandSupport.bulkPut(remoteCatalogOverrides);
  }
}

export function findBrandInCatalog(brandInput: string): BrandSupport | undefined {
  const normalized = brandInput.trim().toLowerCase();
  if (!normalized) return undefined;
  return getActiveBrandCatalog().find(
    (b) =>
      b.brandId === normalized ||
      b.displayName.toLowerCase() === normalized ||
      b.aliases.some((alias) => normalized.includes(alias)),
  );
}

export function buildOfficialSupportFallbackUrl(brandName: string): string {
  const q = encodeURIComponent(`${brandName} official india customer care nodal officer`);
  return `https://www.google.com/search?q=${q}`;
}
