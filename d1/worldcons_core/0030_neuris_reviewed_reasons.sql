-- The original six citation-only permissions stay unchanged. Two independently
-- reviewed court texts need extra insertions after the citation reconstruction.
-- Replace the view in one migration batch. Both existing write triggers still
-- require the exact reconstructed version and its approved parent.
-- @d1-verify {"type":"view","name":"bverfg_neuris_reviewed_reasons_v1","sqlIncludes":["e2e_commit_guards_v1","reasonComparisonVerified","worldcons.neuris-reviewed-reasons.v1","aeefcaf28d434341044ddde99c9590ae6fdee426a053ebffdb262d383e4f5e9e","b76962d8db4a0561c16ef46161db4006363a71553593a25c87caac60bfef4f8c"]}
-- @d1-verify {"type":"view","name":"bverfg_neuris_pinpoint_authority_v1","sqlIncludes":["WITH RECURSIVE","UNION ALL SELECT article_id,next_id,next_hash,body FROM bverfg_neuris_reviewed_reasons_v1"]}
CREATE VIEW IF NOT EXISTS bverfg_neuris_reviewed_reasons_v1 AS
WITH RECURSIVE
pins(article_id,parent_id,parent_hash,generation,verification,first_id,first_hash,base,rev,before_sha,after_sha,edits,citation_sha,court_sha,detail_ref,normalization,job,insertions) AS (
  VALUES
    ('1c913329-74f6-48c5-848e-824afff3d782','73463d7e-b122-5a7f-a131-19d3478d6fe8','975b8e2599ce490f06f42978854469576cafebf0d5f9fd5fefc0520515a38aaa','7c3619a477a5a5c008b9dbeed6dabb07aa69e0d83a93ea658449ef1621305a41','87f2c371be8edbcd17b0294cf7f741f7b3189759675fed5e0f5aa240df45568e','73463d7e-b122-5a7f-a131-19d3478d6fe8','975b8e2599ce490f06f42978854469576cafebf0d5f9fd5fefc0520515a38aaa','f6996ddfb7f37474c9d3d2a39266fe0413ed8eed89209ad751cfeaf327ea700b',1,'f6996ddfb7f37474c9d3d2a39266fe0413ed8eed89209ad751cfeaf327ea700b','aeefcaf28d434341044ddde99c9590ae6fdee426a053ebffdb262d383e4f5e9e','[[4915,1," <42>"],[5287,1," <66>"],[5689,1," <337 f. Rn. 4> "]]','15775a708c037ce4363f061204dbb35f8632664ae7f16c2a4bad9eaf3b89ef83','21e61b3a4e1c70b0eedefb0eec4f56b1513278d04ba3235ba043c2d91ddea9ed','stages/private-neuris/bverfg-neuris-private-v1/detail/1ecf0fa9e66c442517ca0f80813f7062e2afd04ffcd1f64ab83212c68926e540.json','stages/private-neuris/bverfg-neuris-normalize-private-v1/495d02e180d79aa4b2fa1119b1a47141a442dcd36f6caec0f79bcb8231b05e85.json','b927ff0c-1fa7-44ca-9c78-3ffc83c231e1','[[69,"I. "],[4228,"I"]]'),
    ('6c1885ff-b137-4936-b190-ebf9d1862a5c','177e0469-b850-54ab-a0ee-41559230d4ba','2ec9307ce215cf20641bb69021c7c092287bbfd113b672d2d8fd08aca15a89ad','88e73f15a721b4a2a01c819382af519ef0d0345d6d1503282b4b86a33895e73c','60369444b35b44df0d23d7714fe53deab98cf78f9a1f91a7f10ce5717ef9906b','177e0469-b850-54ab-a0ee-41559230d4ba','2ec9307ce215cf20641bb69021c7c092287bbfd113b672d2d8fd08aca15a89ad','90ee954640636db1d6de7478479c5654131b7d7b742758babbaa93addc46dd19',1,'90ee954640636db1d6de7478479c5654131b7d7b742758babbaa93addc46dd19','b76962d8db4a0561c16ef46161db4006363a71553593a25c87caac60bfef4f8c','[[3221,1," <25 f.>"],[3765,1," <292>"],[4046,1," <82>"],[4338,1," <232 Rn. 9>"],[4347,1," <52 Rn. 94> "],[4395,1," <396 f. Rn. 61> "],[4683,1," <210 Rn. 75> "],[4703,1," <30 Rn. 39> "],[4751,1," <408 Rn. 82> "],[5203,1," <232 Rn. 9>"],[5214,1," <359 Rn. 24>"],[5469,1," <190 Rn. 37> "],[6020,1," <86 Rn. 67>"],[6279,1," <369>"],[6290,1," <230 f. Rn. 177>"],[6692,1," <315 f.>"],[6703,1," <232 Rn. 180>"],[7174,1," <316>"],[7192,1," <512>"],[7202,1," <233>"],[7212,1," <336>"],[7964,1," <195 f.>"],[7975,1," <316 f.>"],[7986,1," <187 f.>"],[7996,1," <106 f.>"],[8176,1," <196>"],[8187,1," <317>"],[8198,1," <233 Rn. 185>"],[8583,1," <405>"],[8592,1," <31>"],[8602,1," <112>"],[8712,1," <780 f.>"],[8965,1," <196 f.>"],[8983,1," <151>"],[9326,1," <1797>"],[9709,1," <151 f.>"],[10099,1," <48 ff.>"],[10629,1," <241>"],[10638,1," <94 f.>"],[10648,1," <284 f.>"],[10659,1," <359 f.>"],[11168,1," <425 f.>"],[11178,1," <204>"],[14275,1," <196>"],[14293,1," <425>"],[15675,1," <196>"],[15693,1," <425>"],[15929,1," <388>"],[18070,1," <241>"],[18079,1," <94 f.>"],[18089,1," <284 f.>"],[18100,1," <359 f.>"],[18616,1," <359 f.>"],[19573,1," <48 ff.>"],[19844,1," <196>"],[19862,1," <425 f.>"],[19872,1," <204>"],[20253,1," <195 f.>"],[20264,1," <316 f.>"],[20275,1," <187 f.>"],[20285,1," <106 f.>"],[20296,1," <232 Rn. 181>"]]','ff86ef9f81be2a18b4a153da6db5a50ef4600ad2c22c998ff09f3a177dd4f44c','1355c421c0fc6f056e8f2cb522a2bd68ac2fcb032cbdb917bbd6a35b4a25fdf8','stages/private-neuris/bverfg-neuris-private-v1/detail/5bb761516529985334207dd5725260a8618dcec72863553cf2c2e78e86049bf0.json','stages/private-neuris/bverfg-neuris-normalize-private-v1/e5cbdc849c90324c30d4946c1b556287bf72d2b7986129f86431f0ad694b5d2c.json','d98eba95-5d81-41a0-a315-490b3396dd9a','[[7695," "]]')
),
permissions AS (
 SELECT t.*,json_extract(e.evidence_document,'$.versionId') next_id,
   json_extract(e.evidence_document,'$.versionHash') next_hash
 FROM pins t
 JOIN e2e_core_write_authorizations_v1 x ON x.article_id=t.article_id
 JOIN e2e_commit_guards_v1 z ON z.token=x.token AND z.assertion=1
 JOIN articles a ON a.id=t.article_id AND a.source_key='de-bverfg' AND a.content_hash=t.base
 JOIN bverfg_neuris_releases_v1 r ON r.article_id=t.article_id AND r.version_id=t.first_id AND r.version_hash=t.first_hash
 JOIN e2e_generation_heads_v1 h ON h.article_id=t.article_id AND h.generation_id=t.generation
 JOIN e2e_generation_progress_v1 gp ON gp.generation_id=h.generation_id AND gp.state='completed_verified'
 JOIN e2e_verification_evidence_v1 ev ON ev.generation_id=h.generation_id AND ev.evidence_id=t.verification AND ev.result='completed_verified'
 JOIN article_publications_p3 p ON p.article_id=t.article_id AND p.state='published' AND p.version_id=t.parent_id AND p.revision=CAST(t.rev AS TEXT)
 JOIN e2e_approval_evidence_v1 e ON e.article_id=t.article_id AND e.policy_version='worldcons.neuris-pinpoint-correction.v1'
 WHERE (a.status='summarized' AND a.review_state='approved' AND a.lifecycle_review_state='approved'
   AND a.lifecycle_attention_state='clear' AND a.cleaned_text IS NULL AND a.summary_json IS NULL)
 AND (json_extract(e.evidence_document,'$.schema')='worldcons.neuris-pinpoint-approval.v1'
   AND json_extract(e.evidence_document,'$.articleId')=a.id
   AND json_extract(e.evidence_document,'$.approvalKey')=e.approval_key
   AND json_extract(e.evidence_document,'$.approvalSnapshotHash')=e.approval_snapshot_hash
   AND json_extract(e.evidence_document,'$.sourceContentHash')=e.source_content_hash)
 AND (json_extract(e.evidence_document,'$.sourceArtifactHash')=e.source_artifact_hash
   AND json_extract(e.evidence_document,'$.operatorReviewHash')=e.source_artifact_hash
   AND e.source_artifact_ref='core:neuris-pinpoint:'||e.source_artifact_hash
   AND json_extract(e.evidence_document,'$.actorId')='worldcons-neuris-pinpoint-repair'
   AND json_extract(e.evidence_document,'$.humanApproval')=0 AND json_extract(e.evidence_document,'$.legalAccuracyVerified')=0)
 AND (json_extract(e.evidence_document,'$.sourceArtifact.versionId')=t.parent_id
   AND json_extract(e.evidence_document,'$.sourceArtifact.versionHash')=t.parent_hash
   AND json_extract(e.evidence_document,'$.sourceArtifact.generation')=t.generation
   AND json_extract(e.evidence_document,'$.sourceArtifact.verification')=t.verification
   AND json_extract(e.evidence_document,'$.sourceArtifact.ledger')='852d283ddf9e8ccc8e7fca497c9e4ad82c8d35958000705e3813b5773edaf5e6')
 AND (json_extract(e.evidence_document,'$.sourceArtifact.before')=t.before_sha
   AND json_extract(e.evidence_document,'$.sourceArtifact.after')=t.after_sha
   AND json_extract(e.evidence_document,'$.sourceArtifact.court.bodySha256')=t.after_sha
   AND length(json_extract(e.evidence_document,'$.sourceArtifact.court.htmlSha256'))=64
 AND json_extract(e.evidence_document,'$.checks.reasonComparisonVerified')=1
 AND json_extract(e.evidence_document,'$.sourceArtifact.schema')='worldcons.neuris-reviewed-reasons.v1'
 AND json_extract(e.evidence_document,'$.sourceArtifact.court.state')='equal'
 AND json_extract(e.evidence_document,'$.sourceArtifact.court.htmlSha256')=t.court_sha
 AND json_extract(e.evidence_document,'$.sourceArtifact.citationBody')=t.citation_sha
 AND json_extract(e.evidence_document,'$.sourceArtifact.reasonReview.detail')=t.detail_ref
 AND json_extract(e.evidence_document,'$.sourceArtifact.reasonReview.normalization')=t.normalization
 AND json_extract(e.evidence_document,'$.sourceArtifact.reasonReview.job')=t.job
 AND json_extract(e.evidence_document,'$.sourceArtifact.reasonReview.edits')=t.insertions
   AND json_extract(e.evidence_document,'$.sourceArtifact.references')=json_array_length(t.edits))
),
-- The pinned originals have no supplementary Unicode codepoints. SQLite
-- character offsets therefore agree with the checked JS offsets. Work backwards.
rebuilt(article_id,next_id,next_hash,i,edits,body) AS (
 SELECT t.article_id,t.next_id,t.next_hash,json_array_length(t.edits),t.edits,v.cleaned_text
 FROM permissions t JOIN article_content_versions_p3 v ON v.article_id=t.article_id
   AND v.id=t.parent_id AND v.content_hash=t.parent_hash AND v.revision=CAST(t.rev AS TEXT)
 UNION ALL
 SELECT b.article_id,b.next_id,b.next_hash,b.i-1,b.edits,
   substr(b.body,1,json_extract(j.value,'$[0]'))||json_extract(j.value,'$[2]')||
   substr(b.body,1+json_extract(j.value,'$[0]')+json_extract(j.value,'$[1]'))
 FROM rebuilt b JOIN json_each(b.edits) j ON j.key=b.i-1
 WHERE b.i>0 AND substr(b.body,1+json_extract(j.value,'$[0]'),json_extract(j.value,'$[1]'))
   =CASE json_extract(j.value,'$[1]') WHEN 0 THEN '' WHEN 1 THEN ' ' END
),
final(article_id,next_id,next_hash,i,insertions,body) AS (
 SELECT b.article_id,b.next_id,b.next_hash,json_array_length(t.insertions),t.insertions,b.body
 FROM rebuilt b JOIN pins t ON b.article_id=t.article_id WHERE b.i=0
 UNION ALL
 SELECT b.article_id,b.next_id,b.next_hash,b.i-1,b.insertions,
   substr(b.body,1,json_extract(j.value,'$[0]'))||json_extract(j.value,'$[1]')||
   substr(b.body,1+json_extract(j.value,'$[0]'))
 FROM final b JOIN json_each(b.insertions) j ON j.key=b.i-1
 WHERE b.i>0 AND json_extract(j.value,'$[1]') IN (' ','I','I. ')
)
SELECT article_id,next_id,next_hash,body FROM final WHERE i=0;

DROP VIEW bverfg_neuris_pinpoint_authority_v1;
CREATE VIEW IF NOT EXISTS bverfg_neuris_pinpoint_authority_v1 AS
WITH RECURSIVE
pins(article_id,parent_id,parent_hash,generation,verification,first_id,first_hash,base,rev,before_sha,after_sha,edits) AS (
  VALUES
    ('343152fe-a05b-4aa1-b9eb-df7a918f9af0','1227cdb7-4e76-5f86-aa4b-0468934058c8','9b1aa9ecc3c0c4240cd75f1feef700d2e3c1c6c1e7fdff7f487b3a899bdd836e',
     'bb9b5dc2fb085255a0530502203a503df5b60b71ec032b98e32fe72b9ca0268c','2103e5e3d7e40d1879ac94ea8e57b8df27ca62445479343cc3f0ad6c79349fa2',
     '1227cdb7-4e76-5f86-aa4b-0468934058c8','9b1aa9ecc3c0c4240cd75f1feef700d2e3c1c6c1e7fdff7f487b3a899bdd836e','d800cdeef903cf763488274c9188a49e3affaa0499c6e6b6e2e82716c3cf4932',1,
     'd800cdeef903cf763488274c9188a49e3affaa0499c6e6b6e2e82716c3cf4932','3ec1ea6807b09e6307fa97489cfe8c6dbfda81e6c5adc9e2da0cd4bf0733ce29',
     '[[3862,1," <42>"],[4234,1," <66>"],[4646,1," <337 f. Rn. 4> "]]'),
    ('65c31d36-ebbe-4d49-bdd7-6ee83f3bb343','8144ef8c-cc1a-50c3-ae60-c6374da12fc6','01d957b4fa6d23809a6f8976eff79ba131cd651e4bb8a1c156a88c63aaccbfff',
     'b71632ab96e0cc0c1a8d4eaaf2d30c83b7a26c1b601a5736fe10e047ddf3f5ad','10d61372cc123ffb49d76e3ea5a605e3dbb9d72e2df6efc0587545925855c98a',
     '8144ef8c-cc1a-50c3-ae60-c6374da12fc6','01d957b4fa6d23809a6f8976eff79ba131cd651e4bb8a1c156a88c63aaccbfff','07d4659f3262c56e2a63af2cf99b7986fcb6269de38a15b297bcb4c6b8380dd1',1,
     '07d4659f3262c56e2a63af2cf99b7986fcb6269de38a15b297bcb4c6b8380dd1','cc670fb5d726993210bffde2fadf9265b63b4ebfbeec3fda0200d9d69d7a8a23',
     '[[35791,1," <24 f.>"],[35801,1," <248>"],[35939,1," <25 f.>"],[35949,1," <248>"],[35960,1," <136>"],[37598,1," <92 f.>"],[37608,1," <196 f.>"],[37618,1," <272>"],[37628,1," <127>"],[37638,1," <258>"],[37648,1," <58 f.>"],[37659,1," <270>"],[40235,1," <2001>"],[40244,1," <152>"],[40263,1," <2009>"],[40272,1," <495 f.>"],[40290,1," <2010>"],[40299,1," <350>"],[40335,1," <205 ff.>"],[40372,1," <10>"],[40488,1," <240>"],[40547,1," <2016>"],[40836,1," <116>"],[40925,1," <288ff.>"],[40936,1," <369>"],[41172,1," <362 f. Rn. 18 f.>"],[42694,1," <363 Rn. 22>"],[43830,1," <1021>"],[44335,1," <364 Rn. 25>"],[45096,1," <37>"],[45841,1," <2009>"],[45850,1," <497>"],[45868,1," <2010>"],[45877,1," <357>"],[46795,1," <146 f.>"],[46806,1," <396 f.>"],[46817,1," <363>"],[46828,1," <148>"],[46839,1," <163>"],[46850,1," <235 f. Rn. 12>"],[46968,1," <235 ff.>"],[47210,1," <2016>"],[48604,1," <10>"],[48886,1," <2010>"],[48895,1," <357 f.>"],[51651,1," <119 ff.>"],[52073,1," <432>"],[53021,1," <127 f.>"],[53445,1," <127>"],[54995,1," <169>"],[55006,1," <258>"],[55506,1," <33 f.>"],[55517,1," <396>"],[55528,1," <256>"],[55559,1," <307 f.>"],[55570,1," <358 f.>"],[58980,1," <202>"],[61787,1," <145 f.> "],[62680,1," <369 Rn. 41>"],[66427,1," <233>"]]'),
    ('bfc1274b-98b7-4f64-8e40-f5abfe97fbbb','1b034b51-654c-5522-ae74-2da62cbaf8d9','c0a7b00da7c46ee749fc7d1a526d319a85e34618e43613bb8950aafab6682e1c',
     '5d4fea807367a87c0c866f4aabad9b8341948ff8622910c2aaead98c3da39259','7ad910c1faedf8bf015ee1f14af4fa376b4e566fc36c584e08f11c6569a941bd',
     '1b034b51-654c-5522-ae74-2da62cbaf8d9','c0a7b00da7c46ee749fc7d1a526d319a85e34618e43613bb8950aafab6682e1c','21af769930f79e332414c4741fa90588698f06308b650b933df7e29ca38a3a98',1,
     '21af769930f79e332414c4741fa90588698f06308b650b933df7e29ca38a3a98','ce77d8a6c7fdaa793b79ab2c56273dd6f9b4406e7a41b9d10c5c2f37a98b225e',
     '[[3162,1," <43 f.>"],[3173,1," <122>"],[3543,1," <371>"],[3554,1," <355>"],[3565,1," <246>"],[3576,1," <393>"]]'),
    ('cdca1193-49ee-47d1-a8d6-51181c047016','d4b082eb-ce07-5839-a47b-1561c7c0d639','1f3f7c19a395d8ba90130c1fe9d606c7fccc4a556348f624e19d0168a423a999',
     '262365f183c0a7405561f8a3b2d1da5755e5340fc6b132b04a9160e000e513d2','f113e7922535ac83bc56d26a76255dc3fbaab529b2e3c201e340fbdba6dd144a',
     'd4b082eb-ce07-5839-a47b-1561c7c0d639','1f3f7c19a395d8ba90130c1fe9d606c7fccc4a556348f624e19d0168a423a999','2d48e59eecc72652f991d46f24abcf04e4cfcbe215c4241c0f080affee287734',1,
     '2d48e59eecc72652f991d46f24abcf04e4cfcbe215c4241c0f080affee287734','5eda5051d80ee73222a25ceeae55692e656332bbb8f4233268641b4b74ed16f2',
     '[[1453,1," <255>"],[1462,1," <66>"],[1688,1," <238>"],[2512,1," <219 f.>"]]'),
    ('e1c4209d-5349-4e90-a078-f874428e5952','44d1a07d-565f-5722-a71f-d8958aa4818c','26c4948606d444ca2a52acda84599e3df7536ca6437fe40a69d17b71aee9ccf4',
     'ddcb48cf4efbc9230516cfc30c67dcd9e504199b1fa44e37f9050e45ef1ff6c9','30d8287802539e64056e992ac92ece7adf61a0d21afcde14244d25e141b7261c',
     '44d1a07d-565f-5722-a71f-d8958aa4818c','26c4948606d444ca2a52acda84599e3df7536ca6437fe40a69d17b71aee9ccf4','1030abbf903d2a4da35f1755be718dd9df93ad00f4a8e5cc613c1427f585f880',1,
     '1030abbf903d2a4da35f1755be718dd9df93ad00f4a8e5cc613c1427f585f880','a52f6f0f5818d0103d903843f24407644bad08d3745501925064431dce01b7a2',
     '[[6199,1," <3>"],[6209,1," <312>"],[6219,1," <216 f.>"],[6229,1," <27>"],[6239,1," <58>"],[6250,1," <232 Rn. 86>"],[6261,1," <166 Rn. 10>"],[6271,1," <63 Rn. 11> "],[6325,1," <373 Rn. 37> "],[6389,1," <184 Rn. 17> "],[6471,1," <202 f. Rn. 30> "],[6541,1," <359 Rn. 40> "],[6612,1," <322 Rn. 67> "],[6785,1," <161 Rn. 24> "],[7020,1," <216>"],[7031,1," <166 Rn. 10>"],[7042,1," <203 Rn. 31>"],[7053,1," <359 Rn. 41>"],[7064,1," <323 Rn. 67>"],[7289,1," <203 Rn. 32>"],[7300,1," <360 Rn. 43>"],[7523,1," <337 f. Rn. 4> "],[7710,1," <203 Rn. 32>"],[7721,1," <360 Rn. 43>"],[8043,1," <203 Rn. 32>"],[8054,1," <360 Rn. 43>"],[9308,1," <33 Rn. 91> "],[9665,1," <354>"],[9675,1," <232>"],[9867,1," <354>"],[9877,1," <232>"]]'),
    ('efc69a14-641f-4475-8a64-89eb16ea16d4','ae417004-f5b6-5111-a0f9-af1328a84022','5d32d9477f7e9c1185257439c76f98298e29ecd30befda30024f19f8c0ad636a',
     'e9a62ee045dc017e60bb446757deb7fd9238e8dd2b5e379927495661ae5c5222','a30aeb05322ce328be3f57057d6744a38e9641a51f1a03ef146159688ec22936',
     '4ebf133a-4bba-5a3e-ab91-c8f97dcf75df','ca249adab3701a4199ec3e8c6c3c18234560313f86403218d415ef37f83b31bf','797822c89770fd1f9eb910627a8473c2d17cab87185b08d27d67764b571a6646',2,
     'aaf379129cfa8211f7211e70f1d275eb2c2f36a27076e2330080513743fd7d22','842ccafab126b436a871e6f5a8376d6fbf3ae368ee5286f73bb53e92bdac890d',
     '[[1458,1," <C>"],[1528,1," <C>"],[5753,1," <B>"],[28472,1," <18 Rn. 25> "],[28505,1," <18 Rn. 56> "],[28894,1," <67 f.>"],[28905,1," <194 Rn. 160>"],[28916,1," <200 Rn. 18>"],[28927,1," <198 Rn. 20> "],[28971,1," <282 f. Rn. 40> "],[29012,1," <140 Rn. 130> "],[29065,1," <295 f. Rn. 26> "],[29305,1," <19 Rn. 57>"],[29414,1," <319>"],[29424,1," <68>"],[29435,1," <259 Rn. 5>"],[29446,1," <200 Rn. 18>"],[29457,1," <282 Rn. 40>"],[29467,1," <140 Rn. 130>"],[29478,1," <296 Rn. 26>"],[29851,1," <72 f.>"],[29860,1," <68>"],[29869,1," <19 f. Rn. 57>"],[30088,1," <30>"],[30099,1," <318 f.>"],[30110,1," <200 Rn. 18>"],[30120,1," <140 Rn. 130>"],[30131,1," <296 Rn. 26>"],[30292,1," <200 Rn. 18>"],[30303,1," <199 Rn. 20>"],[30312,1," <19 Rn. 57>"],[30322,1," <140 Rn. 130>"],[30698,1," <73>"],[30709,1," <201 Rn. 19>"],[30720,1," <199 Rn. 21>"],[30729,1," <20 Rn. 58>"],[31090,1," <259 Rn. 6>"],[31099,1," <22 Rn. 58>"],[31110,1," <201 Rn. 20>"],[31121,1," <199 Rn. 22>"],[31132,1," <287 Rn. 53>"],[31143,1," <298 f. Rn. 34>"],[32894,1," <74> "],[33039,1," <92 Rn. 45>"],[33048,1," <103 Rn. 209>"],[35158,1," <368, 379>"],[35166,1," <69>"],[35176,1," <337>"],[35714,1," <31 f.>"],[35942,1," <3, 45>"],[36020,1," <150 f.>"],[36031,1," <184 f. Rn. 58>"],[36357,1," <383 ff.>"],[36683,1," <73>"],[36693,1," <68>"],[37126,1," <69 f.>"],[37837,1," <59 f.>"],[37846,1," <99 Rn. 199>"],[38672,1," <100 Rn. 199> "],[39436,1," <102 f.Rn. 206 ff.> "],[40050,1," <59 f.>"],[41547,1," <346>"],[41558,1," <232>"],[41805,1," <232>"],[42683,1," <234 f.>"],[43329,1," <357>"],[44403,1," <85 f.>"],[44413,1," <358>"],[44927,1," <86>"],[44937,1," <389>"],[44948,1," <154>"],[44959,1," <188 Rn. 68>"],[45447,1," <389>"],[46822,1," <95>"],[46841,1," <278>"],[46851,1," <57 Rn. 25>"],[47365,1," <95>"],[47384,1," <278>"],[47665,1," <30>"],[47674,1," <12>"],[48188,1," <12>"],[48198,1," <92 Rn. 45>"],[48207,1," <103 Rn. 209>"],[48422,1," <64 ff. Rn. 107 ff.>"],[48879,1," <61 Rn. 100> "]]')
),
permissions AS (
 SELECT t.*,json_extract(e.evidence_document,'$.versionId') next_id,
   json_extract(e.evidence_document,'$.versionHash') next_hash
 FROM pins t
 JOIN e2e_core_write_authorizations_v1 x ON x.article_id=t.article_id
 JOIN e2e_commit_guards_v1 z ON z.token=x.token AND z.assertion=1
 JOIN articles a ON a.id=t.article_id AND a.source_key='de-bverfg' AND a.content_hash=t.base
 JOIN bverfg_neuris_releases_v1 r ON r.article_id=t.article_id AND r.version_id=t.first_id AND r.version_hash=t.first_hash
 JOIN e2e_generation_heads_v1 h ON h.article_id=t.article_id AND h.generation_id=t.generation
 JOIN e2e_generation_progress_v1 gp ON gp.generation_id=h.generation_id AND gp.state='completed_verified'
 JOIN e2e_verification_evidence_v1 ev ON ev.generation_id=h.generation_id AND ev.evidence_id=t.verification AND ev.result='completed_verified'
 JOIN article_publications_p3 p ON p.article_id=t.article_id AND p.state='published' AND p.version_id=t.parent_id AND p.revision=CAST(t.rev AS TEXT)
 JOIN e2e_approval_evidence_v1 e ON e.article_id=t.article_id AND e.policy_version='worldcons.neuris-pinpoint-correction.v1'
 WHERE (a.status='summarized' AND a.review_state='approved' AND a.lifecycle_review_state='approved'
   AND a.lifecycle_attention_state='clear' AND a.cleaned_text IS NULL AND a.summary_json IS NULL)
 AND (json_extract(e.evidence_document,'$.schema')='worldcons.neuris-pinpoint-approval.v1'
   AND json_extract(e.evidence_document,'$.articleId')=a.id
   AND json_extract(e.evidence_document,'$.approvalKey')=e.approval_key
   AND json_extract(e.evidence_document,'$.approvalSnapshotHash')=e.approval_snapshot_hash
   AND json_extract(e.evidence_document,'$.sourceContentHash')=e.source_content_hash)
 AND (json_extract(e.evidence_document,'$.sourceArtifactHash')=e.source_artifact_hash
   AND json_extract(e.evidence_document,'$.operatorReviewHash')=e.source_artifact_hash
   AND e.source_artifact_ref='core:neuris-pinpoint:'||e.source_artifact_hash
   AND json_extract(e.evidence_document,'$.actorId')='worldcons-neuris-pinpoint-repair'
   AND json_extract(e.evidence_document,'$.humanApproval')=0 AND json_extract(e.evidence_document,'$.legalAccuracyVerified')=0)
 AND (json_extract(e.evidence_document,'$.sourceArtifact.versionId')=t.parent_id
   AND json_extract(e.evidence_document,'$.sourceArtifact.versionHash')=t.parent_hash
   AND json_extract(e.evidence_document,'$.sourceArtifact.generation')=t.generation
   AND json_extract(e.evidence_document,'$.sourceArtifact.verification')=t.verification
   AND json_extract(e.evidence_document,'$.sourceArtifact.ledger')='852d283ddf9e8ccc8e7fca497c9e4ad82c8d35958000705e3813b5773edaf5e6')
 AND (json_extract(e.evidence_document,'$.sourceArtifact.before')=t.before_sha
   AND json_extract(e.evidence_document,'$.sourceArtifact.after')=t.after_sha
   AND json_extract(e.evidence_document,'$.sourceArtifact.court.bodySha256')=t.after_sha
   AND length(json_extract(e.evidence_document,'$.sourceArtifact.court.htmlSha256'))=64
   AND json_extract(e.evidence_document,'$.sourceArtifact.references')=json_array_length(t.edits))
),
-- The pinned originals have no supplementary Unicode codepoints. SQLite
-- character offsets therefore agree with the checked JS offsets. Work backwards.
rebuilt(article_id,next_id,next_hash,i,edits,body) AS (
 SELECT t.article_id,t.next_id,t.next_hash,json_array_length(t.edits),t.edits,v.cleaned_text
 FROM permissions t JOIN article_content_versions_p3 v ON v.article_id=t.article_id
   AND v.id=t.parent_id AND v.content_hash=t.parent_hash AND v.revision=CAST(t.rev AS TEXT)
 UNION ALL
 SELECT b.article_id,b.next_id,b.next_hash,b.i-1,b.edits,
   substr(b.body,1,json_extract(j.value,'$[0]'))||json_extract(j.value,'$[2]')||
   substr(b.body,1+json_extract(j.value,'$[0]')+json_extract(j.value,'$[1]'))
 FROM rebuilt b JOIN json_each(b.edits) j ON j.key=b.i-1
 WHERE b.i>0 AND substr(b.body,1+json_extract(j.value,'$[0]'),json_extract(j.value,'$[1]'))
   =CASE json_extract(j.value,'$[1]') WHEN 0 THEN '' WHEN 1 THEN ' ' END
)
SELECT b.article_id,b.next_id,b.next_hash,b.body FROM rebuilt b WHERE b.i=0
UNION ALL SELECT article_id,next_id,next_hash,body FROM bverfg_neuris_reviewed_reasons_v1;
