const fs = require('fs/promises');
const path = require('path');

class FileStore {
  constructor(file) { this.file = file; this.data = Object.create(null); this.queue = Promise.resolve(); }
  async init() { try { this.data = Object.assign(Object.create(null), JSON.parse(await fs.readFile(this.file, 'utf8'))); } catch (error) { if (error.code !== 'ENOENT') throw error; await fs.mkdir(path.dirname(this.file), { recursive: true }); await this.flush(); } return this.data; }
  async flush(data = this.data) { const tmp = this.file + '.tmp'; await fs.writeFile(tmp, JSON.stringify(data, null, 2)); await fs.rename(tmp, this.file); }
  async mutate(change) { const operation = this.queue.catch(() => {}).then(async () => { const next = Object.assign(Object.create(null), this.data); change(next); await this.flush(next); this.data = next; }); this.queue = operation; return operation; }
  async get(key) { return Object.hasOwn(this.data, key) ? this.data[key] : null; }
  async set(key, value) { await this.mutate(data => { data[key] = value; }); }
  async delete(key) { await this.mutate(data => { delete data[key]; }); }
  async list() { return { ...this.data }; }
}

class DynamoStore {
  constructor(table) { const { DynamoDBClient } = require('@aws-sdk/client-dynamodb'); const { DynamoDBDocumentClient, GetCommand, PutCommand, DeleteCommand } = require('@aws-sdk/lib-dynamodb'); this.client = DynamoDBDocumentClient.from(new DynamoDBClient({})); this.table = table; this.GetCommand = GetCommand; this.PutCommand = PutCommand; this.DeleteCommand = DeleteCommand; }
  async get(key) { const r = await this.client.send(new this.GetCommand({ TableName: this.table, Key: { pk: key } })); return r.Item?.item || null; }
  async init() { const { ScanCommand } = require('@aws-sdk/lib-dynamodb'); const data = Object.create(null); let cursor; do { const result = await this.client.send(new ScanCommand({ TableName: this.table, ConsistentRead: true, ExclusiveStartKey: cursor })); for (const row of result.Items || []) data[row.pk] = row.item; cursor = result.LastEvaluatedKey; } while (cursor); return data; }
  async list() { return this.init(); }
  async set(key, item) { await this.client.send(new this.PutCommand({ TableName: this.table, Item: { pk: key, item, updatedAt: Date.now() } })); }
  async delete(key) { await this.client.send(new this.DeleteCommand({ TableName: this.table, Key: { pk: key } })); }
}
module.exports = { FileStore, DynamoStore };
