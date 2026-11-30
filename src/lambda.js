const { DynamoDBClient, ScanCommand } = require('@aws-sdk/client-dynamodb');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');

// A manual experiment export, not a point-in-time backup.
exports.handler = async () => {
  const dynamodb = new DynamoDBClient({});
  const s3 = new S3Client({});
  const items = [];
  let cursor;
  do {
    const page = await dynamodb.send(new ScanCommand({
      TableName: process.env.DYNAMODB_TABLE,
      ExclusiveStartKey: cursor,
      ConsistentRead: true
    }));
    items.push(...(page.Items || []));
    cursor = page.LastEvaluatedKey;
  } while (cursor);
  const exportedAt = new Date().toISOString();
  const key = `exports/${exportedAt.replace(/[:.]/g, '-')}.json`;
  await s3.send(new PutObjectCommand({
    Bucket: process.env.EXPORT_BUCKET,
    Key: key,
    Body: JSON.stringify({ exportedAt, items }),
    ContentType: 'application/json'
  }));
  return { status: 'ok', exportedAt, count: items.length, key };
};
