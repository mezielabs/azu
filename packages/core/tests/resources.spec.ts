import type { Assert } from '@japa/assert'
import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import type { LucidModel } from '@adonisjs/lucid/types/model'
import { action } from '../src/resources/actions.ts'
import { column } from '../src/resources/columns.ts'
import { defineResource, Resource } from '../src/resources/define_resource.ts'
import { field } from '../src/resources/fields.ts'
import { filter } from '../src/resources/filters.ts'
import { humanize } from '../src/resources/labels.ts'
import { loadResources } from '../src/resources/loader.ts'
import { buildNavigation, canList } from '../src/resources/navigation.ts'
import { ResourceRegistry } from '../src/resources/registry.ts'

/**
 * Runtime only needs the model's name, so these stand in for Lucid
 * models. Typing against real models is tested in apps/demo.
 */
const model = (name: string) => ({ name }) as unknown as LucidModel
class CatalogPolicy {
  viewList() {}
}
class SalesPolicy {
  viewList() {}
}

const resource = (name: string, options: Record<string, unknown> = {}) =>
  defineResource(model(name), { policy: CatalogPolicy, ...options } as never)

test.group('Builders', () => {
  test('section headings serialize only when configured', ({ assert }) => {
    assert.notProperty(field.text('name').toJSON(), 'section')
    assert.equal(field.text('name').section(' Details ').toJSON().section, 'Details')
    assert.isNull(field.text('name').section('Details').section(' ').toJSON().section)
  })

  test('columns serialise with default labels', ({ assert }) => {
    assert.deepEqual(column.decimal('unitPrice').format('currency', 'NGN').sortable().toJSON(), {
      kind: 'decimal',
      name: 'unitPrice',
      label: 'Unit price',
      sortable: true,
      hiddenByDefault: false,
      component: null,
      format: { style: 'currency', currency: 'NGN' },
      colors: null,
      relationTitle: null,
      labels: null,
    })
    assert.include(column.belongsTo('category', 'name').toJSON(), {
      kind: 'belongsTo',
      label: 'Category',
      relationTitle: 'name',
    })
    assert.include(column.custom('stock', 'StockBar').label('In stock').toJSON(), {
      kind: 'custom',
      label: 'In stock',
      component: 'StockBar',
    })
  })

  test('fields serialise their hints', ({ assert }) => {
    assert.include(field.decimal('price').min('0.00').step('0.01').help('In naira').toJSON(), {
      kind: 'decimal',
      label: 'Price',
      min: '0.00',
      step: '0.01',
      help: 'In naira',
      readOnly: false,
    })
    assert.include(field.belongsTo('category').searchable('name').visibleOn('create').toJSON(), {
      searchable: 'name',
      visibleOn: 'create',
    })
    assert.deepEqual(field.select('status').options({ draft: 'Draft' }).toJSON().options, {
      draft: 'Draft',
    })
    assert.include(field.text('sku').ability('update').readOnly().toJSON(), {
      ability: 'update',
      readOnly: true,
    })
  })

  test('filters and actions serialise', ({ assert }) => {
    assert.deepEqual(filter.custom('Low stock', () => {}).toJSON(), {
      kind: 'custom',
      name: 'low-stock',
      label: 'Low stock',
      options: null,
    })
    assert.deepEqual(filter.select('status', { draft: 'Draft' }).toJSON().options, {
      draft: 'Draft',
    })
    assert.deepEqual(
      action
        .bulk('publish')
        .confirm('Sure?')
        .ability('publish')
        .handle(async () => {})
        .toJSON(),
      {
        kind: 'bulk',
        name: 'publish',
        label: 'Publish',
        confirm: 'Sure?',
        ability: 'publish',
        destructive: false,
        fields: [],
      }
    )
  })

  test('an action without an ability checks update', ({ assert }) => {
    assert.equal(action.row('archive').toJSON().ability, 'update')
  })
})

test.group('defineResource', () => {
  test('derives the URL name and labels from the model', ({ assert }) => {
    const items = resource('OrderItem')

    assert.instanceOf(items, Resource)
    assert.equal(items.name, 'order-items')
    assert.equal(items.label, 'Order items')
    assert.equal(items.singularLabel, 'Order item')
    assert.equal(resource('Category', { label: 'Sections' }).label, 'Sections')
  })

  test('produces a plain-JSON schema without handlers or the policy', ({ assert }) => {
    const products = resource('Product', {
      group: 'Catalog',
      title: 'name',
      search: ['name', 'sku'],
      columns: [column.text('name').sortable()],
      fields: [field.text('name')],
      filters: [filter.custom('Low stock', () => {})],
      actions: [action.bulk('publish').handle(async () => {})],
    })
    const schema = products.toSchema()

    assert.deepEqual(JSON.parse(JSON.stringify(schema)), schema)
    assert.include(schema, { name: 'products', label: 'Products', group: 'Catalog', title: 'name' })
    assert.deepEqual(schema.search, ['name', 'sku'])
    assert.lengthOf(schema.columns, 1)
    assert.notProperty(schema, 'policy')
  })
})

test.group('ResourceRegistry', () => {
  test('registers resources and ignores the same one twice', ({ assert }) => {
    const products = resource('Product')
    const registry = new ResourceRegistry().register(products, products)

    assert.deepEqual(registry.all(), [products])
    assert.strictEqual(registry.get('products'), products)
    assert.isUndefined(registry.get('orders'))
  })

  /** One that can't open is only reachable as broken (#128) */
  function assertBroken(assert: Assert, registry: ResourceRegistry, name: string, why: RegExp) {
    assert.isUndefined(registry.get(name))
    assert.notInclude(
      registry.all().map((item) => item.name),
      name
    )
    assert.match(
      registry
        .brokenNamed(name)
        .flatMap((item) => item.problems)
        .join('\n'),
      why
    )
  }

  test('with two resources of one URL name, neither opens', ({ assert }) => {
    const [first, second, other] = [resource('Product'), resource('Product'), resource('Order')]
    const registry = new ResourceRegistry().register(first, other)
    assert.strictEqual(registry.get('products'), first)

    registry.register(second)
    assertBroken(assert, registry, 'products', /Two admin resources are named "products"/)
    assert.deepEqual(registry.brokenNamed('products'), [first, second])
    // By model too, from either one, so relations and widgets can't use them
    for (const item of [first, second]) {
      assert.isUndefined(registry.forModel(item.model))
      assert.strictEqual(registry.brokenFor(item.model), item)
      assert.isNotEmpty(item.problems)
    }
    assert.deepEqual(registry.all(), [other])
  })

  test('an action named delete, which is the built-in Delete', ({ assert }) => {
    const products = resource('Product', { actions: [action.row('delete').handle(() => {})] })
    const registry = new ResourceRegistry().register(products)
    assertBroken(assert, registry, 'products', /declares an action named "delete"/)
  })

  test("filters that clash with the list's parameters or each other", ({ assert }) => {
    // ?columns= is the list's too (U09)
    for (const label of ['Search', 'Sort', 'Columns']) {
      const reserved = resource('Product', { filters: [filter.custom(label, (q) => q)] })
      const registry = new ResourceRegistry().register(reserved)
      const name = label.toLowerCase()
      assertBroken(
        assert,
        registry,
        'products',
        new RegExp(`filter named "${name}", which the list uses`)
      )
    }
    const twice = resource('Product', {
      filters: [filter.select('status', {}), filter.boolean('status')],
    })
    const registry = new ResourceRegistry().register(twice)
    assertBroken(assert, registry, 'products', /two filters named "status"/)
  })

  test('file and image fields without Drive: only that resource', ({ assert }) => {
    const fields = [field.image('photo'), field.file('manual'), field.text('name')]
    const products = resource('Product', { fields })
    const orders = resource('Order', { fields: [field.text('number')] })
    const registry = new ResourceRegistry({ hasDrive: () => false }).register(products, orders)
    assertBroken(
      assert,
      registry,
      'products',
      /\("photo", "manual"\), which store uploads with Drive.*node ace add @adonisjs\/drive/
    )
    assert.deepEqual(registry.all(), [orders])

    const withDrive = resource('Product', { fields })
    assert.deepEqual(new ResourceRegistry().register(withDrive).all(), [withDrive])
  })

  test('every problem is recorded, not only the first', ({ assert }) => {
    const products = resource('Product', {
      actions: [action.row('delete').handle(() => {})],
      filters: [
        filter.boolean('status'),
        filter.boolean('status'),
        filter.custom('Page', () => {}),
      ],
      fields: [field.image('photo')],
    })
    new ResourceRegistry({ hasDrive: () => false }).register(products, resource('Product'))
    assert.lengthOf(products.problems, 5)
  })

  test('a definition Azu cannot read never throws', ({ assert }) => {
    const define = defineResource as (...args: unknown[]) => Resource<any, any>
    // What a circular import leaves behind
    assert.match(define(undefined, {}).problems[0], /needs a Lucid model/)
    assert.match(define({ name: 'Product' }).problems.join(), /^$/)
    assert.match(
      define({ name: 'Product' }, { actions: [undefined], columns: 'name' }).problems.join('\n'),
      /something in "columns".*\n.*something in "actions" that isn't made with action\.row\(\)/
    )
    const thrown = new Error('from the app')
    const broken = define(
      { name: 'Product' },
      {
        columns: [
          {
            toJSON() {
              throw thrown
            },
          },
        ],
      }
    )
    assert.deepEqual(broken.problems, [`Resource "products" couldn't be checked`])
    assert.strictEqual(broken.problemDetails[0].cause, thrown)

    // Several without a model don't clash over a name they don't have
    const registry = new ResourceRegistry().register(define(undefined, {}), define(undefined, {}))
    assert.lengthOf(registry.allBroken(), 2)
  })

  test('anything not made by defineResource', ({ assert }) => {
    const registry = new ResourceRegistry().register({} as never, undefined as never)
    assert.deepEqual(registry.all(), [])
    assert.match(registry.allBroken()[0].problems[0], /defineResource/)
  })

  test("a file that didn't load doesn't take the name of a resource that works", ({ assert }) => {
    const products = resource('Product')
    const standIn = () => Resource.broken('Product', "product.ts couldn't be loaded")
    for (const order of [
      [products, standIn()],
      [standIn(), products],
    ]) {
      const registry = new ResourceRegistry().register(...order)
      assert.strictEqual(registry.get('products'), products)
      assert.deepEqual(registry.brokenNamed('products'), [])
      assert.isUndefined(registry.brokenFor(products.model))
      assert.lengthOf(registry.allBroken(), 1)
    }
    // On its own, it stands for the model its file is named after
    const alone = new ResourceRegistry().register(standIn())
    assert.lengthOf(alone.brokenNamed('products'), 1)
    assert.exists(alone.brokenFor({ name: 'Product' }))
    assert.isUndefined(alone.brokenFor({ name: 'Order' }))
  })
})

test.group('loadResources', () => {
  const definer = new URL('../src/resources/define_resource.ts', import.meta.url).href

  test('imports the default export of every resource file', async ({ assert, fs }) => {
    await fs.create(
      'resources/product_resource.ts',
      `import { defineResource } from '${definer}'\nexport default defineResource({ name: 'Product' } as any, { policy: class {} })\n`
    )
    await fs.create(
      'resources/sales/order_resource.ts',
      `import { defineResource } from '${definer}'\nexport default defineResource({ name: 'Order' } as any, { policy: class {} })\n`
    )
    await fs.create('resources/product_resource.d.ts', `export {}\n`)

    const resources = await loadResources(fs.basePath + '/resources')

    assert.sameMembers(
      resources.map((item) => item.name),
      ['products', 'orders']
    )
  })

  test("a file that throws or exports something else doesn't stop the rest", async ({
    assert,
    fs,
  }) => {
    await fs.create('resources/order_item_resource.ts', `export default { name: 'nope' }\n`)
    await fs.create('resources/tags.ts', `throw new Error('the database password is hunter2')\n`)
    await fs.create(
      'resources/user_resource.ts',
      `import { defineResource } from '${definer}'\nexport default defineResource(undefined as any, {} as any)\n`
    )
    await fs.create(
      'resources/zebra_resource.ts',
      `import { defineResource } from '${definer}'\nexport default defineResource({ name: 'Zebra' } as any, { policy: class {} })\n`
    )

    const resources = await loadResources(fs.basePath + '/resources')
    // Named after their files, so their usual URLs say what's wrong
    assert.deepEqual(
      resources.map((item) => item.name),
      ['order-items', 'tags', 'users', 'zebras']
    )
    const [items, tags, users, zebras] = resources
    assert.match(items.problems[0], /^order_item_resource\.ts must export a resource/)
    // The app's error is kept for the log and doctor, off the page
    assert.deepEqual(tags.problems, ["tags.ts couldn't be loaded"])
    assert.match(String(tags.problemDetails[0].cause), /hunter2/)
    assert.match(users.problems[0], /^user_resource\.ts: defineResource\(\) needs a Lucid model/)
    assert.deepEqual(zebras.problems, [])
  })

  test('treats a missing directory as no resources', async ({ assert, fs }) => {
    assert.deepEqual(await loadResources(fs.basePath + '/does-not-exist'), [])
  })
})

/**
 * A request whose Bouncer allows `viewList` per policy, or throws.
 */
function requestWith(allowed: Map<unknown, boolean | 'throws'> | undefined) {
  const warnings: string[] = []
  const ctx = {
    logger: { warn: (...args: unknown[]) => warnings.push(String(args.at(-1))) },
    bouncer: allowed && {
      with: (policy: unknown) => ({
        allows: async (method: string) => {
          const answer = allowed.get(policy)
          if (answer === 'throws') throw new Error(`viewList failed`)
          return method === 'viewList' && answer === true
        },
      }),
    },
  }
  return { ctx: ctx as unknown as HttpContext, warnings }
}

test.group('Navigation', () => {
  const products = resource('Product', { group: 'Catalog', icon: 'package' })
  const categories = resource('Category', { group: 'Catalog' })
  const orders = defineResource(model('Order'), { policy: SalesPolicy, group: 'Sales' } as never)
  const settings = defineResource(model('Setting'), { policy: SalesPolicy } as never)

  test('groups the resources the user may list, sorted by label', async ({ assert }) => {
    const { ctx } = requestWith(
      new Map<unknown, boolean>([
        [CatalogPolicy, true],
        [SalesPolicy, true],
      ])
    )
    const navigation = await buildNavigation(
      ctx,
      [orders, products, settings, categories],
      '/admin'
    )

    assert.deepEqual(navigation, [
      {
        label: null,
        items: [
          {
            kind: 'resource',
            name: 'settings',
            label: 'Settings',
            icon: null,
            href: '/admin/resources/settings',
            external: false,
          },
        ],
      },
      {
        label: 'Catalog',
        items: [
          {
            kind: 'resource',
            name: 'categories',
            label: 'Categories',
            icon: null,
            href: '/admin/resources/categories',
            external: false,
          },
          {
            kind: 'resource',
            name: 'products',
            label: 'Products',
            icon: 'package',
            href: '/admin/resources/products',
            external: false,
          },
        ],
      },
      {
        label: 'Sales',
        items: [
          {
            kind: 'resource',
            name: 'orders',
            label: 'Orders',
            icon: null,
            href: '/admin/resources/orders',
            external: false,
          },
        ],
      },
    ])
  })

  test('orders groups by config and resources by order, then by label (FR-16)', async ({
    assert,
  }) => {
    const { ctx } = requestWith(
      new Map<unknown, boolean>([
        [CatalogPolicy, true],
        [SalesPolicy, true],
      ])
    )
    const tags = resource('Tag', { group: 'Catalog' })
    const brands = resource('Brand', { group: 'Catalog' })
    const ordered = [
      resource('Product', { group: 'Catalog', order: 1 }),
      resource('Category', { group: 'Catalog', order: 2 }),
      tags,
      brands,
      defineResource(model('Order'), { policy: SalesPolicy, group: 'Sales' } as never),
      defineResource(model('Report'), { policy: SalesPolicy, group: 'Reports' } as never),
      defineResource(model('Media'), { policy: SalesPolicy, group: 'Assets' } as never),
      settings,
    ]
    const navigation = await buildNavigation(ctx, ordered, '/admin', {
      groups: ['Sales', 'Catalog'],
    })

    assert.deepEqual(
      navigation.map((group) => [group.label, group.items.map((item) => item.name)]),
      [
        // Ungrouped first, then the configured groups, then the rest by label
        [null, ['settings']],
        ['Sales', ['orders']],
        // Ordered resources first, then the rest by label
        ['Catalog', ['products', 'categories', 'brands', 'tags']],
        ['Assets', ['media']],
        ['Reports', ['reports']],
      ]
    )
  })

  test('hides resources whose viewList denies the user', async ({ assert }) => {
    const { ctx } = requestWith(
      new Map<unknown, boolean>([
        [CatalogPolicy, true],
        [SalesPolicy, false],
      ])
    )
    const navigation = await buildNavigation(ctx, [orders, products], '/admin')

    assert.deepEqual(
      navigation.flatMap((group) => group.items.map((item) => item.name)),
      ['products']
    )
  })

  test('hides a resource whose policy has no viewList method', async ({ assert }) => {
    class EmptyPolicy {}
    const { ctx, warnings } = requestWith(new Map([[EmptyPolicy, true]]))
    const empty = defineResource(model('Empty'), { policy: EmptyPolicy } as never)

    assert.isFalse(await canList(ctx, empty))
    assert.lengthOf(warnings, 0)
  })

  test('hides a resource whose viewList throws, and logs why', async ({ assert }) => {
    const { ctx, warnings } = requestWith(new Map([[CatalogPolicy, 'throws']]))

    assert.isFalse(await canList(ctx, products))
    assert.match(warnings[0], /viewList/)
  })

  test('hides everything without Bouncer', async ({ assert }) => {
    const { ctx } = requestWith(undefined)

    assert.deepEqual(await buildNavigation(ctx, [products, orders], '/admin'), [])
  })
})

test.group('Labels', () => {
  test('known acronyms are capitals, plurals included; other words are left alone', ({
    assert,
  }) => {
    const cases: Record<string, string> = {
      sku: 'SKU',
      skuCode: 'SKU code',
      id: 'ID',
      userId: 'User ID',
      ids: 'IDs',
      imageUrl: 'Image URL',
      imageUrls: 'Image URLs',
      apiKey: 'API key',
      vatRate: 'VAT rate',
      uuid: 'UUID',
      ApiKeys: 'API keys',
      // Words that merely start or end like one
      idea: 'Idea',
      identity: 'Identity',
      status: 'Status',
      guid: 'Guid',
    }
    for (const [name, label] of Object.entries(cases)) {
      assert.equal(humanize(name), label, name)
    }
  })

  test('fields, columns, filters and actions use them; an explicit label() wins', ({ assert }) => {
    assert.equal(field.text('sku').toJSON().label, 'SKU')
    assert.equal(column.text('imageUrl').toJSON().label, 'Image URL')
    assert.equal(filter.boolean('hasVat').toJSON().label, 'Has VAT')
    assert.equal(
      action
        .row('regenerateUuid')
        .handle(async () => {})
        .toJSON().label,
      'Regenerate UUID'
    )
    assert.equal(field.text('sku').label('Sku').toJSON().label, 'Sku')
    assert.equal(column.text('sku').label('Stock code').toJSON().label, 'Stock code')
  })
})
