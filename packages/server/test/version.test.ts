import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { SERVER_VERSION } from '../src/server'
import { SDK_VERSION } from '../../client/src/index'

const version = (pkg: string) => JSON.parse(readFileSync(path.join(__dirname, '../..', pkg, 'package.json'), 'utf8')).version

describe('versions', () => {
  it('are the same in every released package and runtime constant', () => {
    const expected = version('server')
    expect({
      protocol: version('protocol'),
      client: version('client'),
      server: version('server'),
      web: version('web'),
      SDK_VERSION,
      SERVER_VERSION,
    }).toEqual({ protocol: expected, client: expected, server: expected, web: expected, SDK_VERSION: expected, SERVER_VERSION: expected })
  })
})
