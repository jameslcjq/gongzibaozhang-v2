import unittest
import numpy as np
from document_meta import printed_headings, header_label, fill_header_gaps, analyze_document, detect_strike, extract_document, ocr_boxes

class DynamicLayoutTests(unittest.TestCase):
    @staticmethod
    def layout(left,right,identity=('序号','人员编号','姓名','工作时间','应计学龄','岗位等级'),tail=('月增资额','起薪年月')):
        fields=list(identity)+list(left)+list(right)+list(tail)
        xs=list(range(0,(len(fields)+1)*100,100))
        boxes=[(0,1,300,20,'2024调整工资标准花名册',.99)]
        for i,p in enumerate(fields):
            if p:boxes.append((xs[i]+10,80,xs[i]+90,100,p,.95))
        a=len(identity);b=a+len(left)
        boxes.extend([(xs[a]+10,30,xs[b]-10,50,'变动前工资',.95),
                      (xs[b]+10,30,xs[b+len(right)]-10,50,'变动后工资',.95)])
        return printed_headings(boxes,xs,130,['列'+str(i+1) for i in range(len(fields))])

    def test_variable_optional_fields(self):
        left=['小计','岗位工资','薪级','薪级工资','岗位津贴']
        right=['小计','岗位工资','薪级','薪级工资','岗位津贴']
        h,ok=self.layout(left,right)
        self.assertTrue(ok)
        self.assertIn('变动前岗位津贴',h)
        self.assertIn('变动后岗位津贴',h)
        h,ok=self.layout(left+['生活补贴'],right+['生活补贴'],identity=('序号','人员编号','姓名','岗位等级'))
        self.assertTrue(ok)
        self.assertIn('变动后生活补贴',h)
        self.assertNotIn('应计学龄',h)

    def test_unknown_printed_column_stays_pending(self):
        h,ok=self.layout(['小计','岗位工资','薪级','薪级工资',''],['小计','岗位工资','薪级','薪级工资','岗位津贴'])
        self.assertFalse(ok)
        self.assertTrue(any(x.startswith('列') for x in h))

    def test_distinct_allowance_labels(self):
        self.assertEqual(header_label('生活补贴'),'生活补贴')
        self.assertEqual(header_label('义教补贴'),'义教补贴')
        self.assertEqual(header_label('岗位津贴'),'岗位津贴')
        self.assertEqual(header_label('义教津贴1'),'义教津贴1')
        self.assertEqual(header_label('义教津贴2'),'义教津贴2')
        self.assertEqual(header_label('工作间断'),'工作间断')
        self.assertEqual(header_label('变动时间'),'变动时间')

    def test_split_allowance_2021_layout_verifies(self):
        left=['小计','岗位工资','薪级工资','义教津贴1','义教津贴2']
        right=['小计','岗位工资','薪级工资','义教津贴1','义教津贴2']
        h,ok=self.layout(left,right,identity=('序号','人员编号','姓名','工作时间','工作间断','变动时间','岗位等级','薪级'))
        self.assertTrue(ok)
        self.assertIn('变动前义教津贴1',h)
        self.assertIn('变动后义教津贴2',h)
        # 2021 printed form has two identical adjacent "义教津贴" headings on both sides
        dup_left=['小计','岗位工资','薪级工资','义教津贴','义教津贴']
        dup_right=['小计','岗位工资','薪级工资','义教津贴','义教津贴']
        h2,ok2=self.layout(dup_left,dup_right,identity=('序号','人员编号','姓名','工作时间','工作间断','变动时间','岗位等级','薪级'))
        self.assertTrue(ok2)
        self.assertIn('薪级',h2)
        self.assertNotIn('变动前薪级',h2)
        self.assertIn('变动前义教津贴1',h2)
        self.assertIn('变动前义教津贴2',h2)
        self.assertIn('变动后义教津贴1',h2)
        self.assertIn('变动后义教津贴2',h2)

    def test_fill_header_gaps_recovers_missing_name_when_salary_split_exists(self):
        fields=['序号','人员编号','列3','性别','列5','列6','应计学龄','最高学历','变动前小计','变动前岗位工资','变动后小计','变动后岗位工资']
        rows=[
            ['1','1001','张三','男','2012.09','12年','4年','本科','3000','1800','3200','1900'],
            ['2','1002','李四','女','2015.08','9年','4年','大专','2800','1700','3000','1800'],
        ]
        filled,all_ok=fill_header_gaps(fields,rows,'grade_promotion')
        self.assertTrue(all_ok)
        self.assertEqual(filled[2],'姓名')
        self.assertEqual(filled[4],'工作时间')
        self.assertEqual(filled[5],'工作年限')

    def test_fill_header_gaps_recovers_tail_delta_month_and_backpay_columns(self):
        fields=['序号','人员编号','姓名','变动前小计','变动前岗位工资','变动后小计','变动后岗位工资','列8','列9','列10','补发金额']
        rows=[
            ['1','1001','张三','3000','1800','3200','2000','200','2021.10','3','600'],
            ['2','1002','李四','2800','1700','3100','2000','300','2021.10','3','900'],
        ]
        filled,all_ok=fill_header_gaps(fields,rows,'salary_standard')
        self.assertTrue(all_ok)
        self.assertEqual(filled[7:],['月增资额','起薪年月','补发月数','补发金额'])

        # Simultaneous adjacent unknown pair (补发月数 + 补发金额) without either printed header
        fields_pair=['序号','人员编号','姓名','变动前小计','变动前岗位工资','变动后小计','变动后岗位工资','列8','列9','列10','列11']
        filled2,all_ok2=fill_header_gaps(fields_pair,rows,'salary_standard')
        self.assertTrue(all_ok2)
        self.assertEqual(filled2[7:],['月增资额','起薪年月','补发月数','补发金额'])

    def test_grade_promotion_with_assessment_and_symmetric_missing_post_cols(self):
        # 上年考核 sits between shared 岗位等级 and 变动前小计; 变动后薪级 & 变动后义教补贴 headers missed
        identity=['序号','人员编号','姓名','性别','工作时间','工作年限','应计学龄','最高学历','岗位等级','上年考核']
        left=['小计','岗位工资','薪级','薪级工资','义教津贴','义教补贴']
        right=['小计','岗位工资','','薪级工资','义教津贴','']
        tail=['月增资额','补发月数','补发金额']
        fields=identity+left+right+tail
        xs=list(range(0,(len(fields)+1)*100,100))
        boxes=[(0,1,400,20,'事业单位工作人员每年一次晋级花名册',.99)]
        for i,p in enumerate(fields):
            if p:boxes.append((xs[i]+10,80,xs[i]+90,100,p,.95))
        h,ok=printed_headings(boxes,xs,130,['列'+str(i+1) for i in range(len(fields))])
        self.assertFalse(ok)
        self.assertEqual(h[8],'岗位等级')
        self.assertEqual(h[10],'变动前小计')
        self.assertEqual(h[16],'变动后小计')
        rows=[
            ['1','1001','张三','男','1985.08','40年','--','大专','专技8级','合格','9090','2935','39级','3894','1276','985','9228','2935','40级','4032','1276','985','138','11','1518'],
            ['2','1002','李四','男','1990.08','36年','2年','大专','专技8级','合格','8714','2935','37级','3618','1176','985','8851','2935','38级','3755','1176','985','137','11','1507'],
        ]
        filled,all_ok=fill_header_gaps(h,rows,'grade_promotion')
        self.assertTrue(all_ok)
        self.assertEqual(filled[18],'变动后薪级')
        self.assertEqual(filled[21],'变动后义教补贴')

    def test_fill_header_gaps_recovers_name_and_work_date_without_gender_col(self):
        fields=['序号','人员编号','列3','列4','工作年限','应计学龄','最高学历','变动前小计']
        rows=[
            ['1','1001','张三','1998.08','28','0','大专','4688'],
            ['2','1002','李四','1999.08','27','0','本科','4422'],
        ]
        filled,all_ok=fill_header_gaps(fields,rows,'salary_standard')
        self.assertTrue(all_ok)
        self.assertEqual(filled[2:4],['姓名','工作时间'])

    def test_fill_header_gaps_probation_regular_and_missing_id(self):
        fields=['列1','列2','姓名','性别','列5','列6','最高学历','变动前小计']
        rows=[
            ['1','1001','张三','男','2022.08','4年','本科','3000'],
            ['2','1002','李四','女','2022.09','3年','大专','2800'],
        ]
        filled,all_ok=fill_header_gaps(fields,rows,'probation_regular')
        self.assertTrue(all_ok)
        self.assertEqual(filled,['序号','人员编号','姓名','性别','工作时间','应计学龄','最高学历','变动前小计'])

    def test_fill_header_gaps_infers_unambiguous_identity_columns(self):
        fields=['列1','人员编号','姓名','列4','列5','列6','列7','列8','岗位等级']
        rows=[
            ['1','1001','张三','男','2012.09','12年','4年','本科','专技11级'],
            ['2','1002','李四','女','2015.08','9年','4年','大专','专技12级'],
            ['3','1003','王五','男','2010.07','14年','3年','硕士','专技10级'],
        ]
        filled,all_ok=fill_header_gaps(fields,rows)
        self.assertTrue(all_ok)
        self.assertEqual(filled,['序号','人员编号','姓名','性别','工作时间','工作年限','应计学龄','最高学历','岗位等级'])

    def test_analyze_document_fills_identity_gaps_and_retries_without_initial_changetype(self):
        identity=['序号','人员编号','姓名','性别','工作时间','工作年限','最高学历','岗位等级']
        left=['小计','岗位工资','薪级','薪级工资']
        right=['小计','岗位工资','薪级','薪级工资']
        tail=['月增资额','起薪年月']
        full=identity+left+right+tail
        xs=list(range(0,(len(full)+1)*100,100))
        im=np.full((500,xs[-1]+10,3),255,dtype=np.uint8)
        bands=[(150,180),(180,210)]
        rows=[
            ['1','1001','张三','男','2012.09','12年','本科','专技11级','3000','1950','13级','1050','3200','2050','14级','1150','200','2024.07'],
            ['2','1002','李四','女','2015.08','9年','大专','专技12级','2800','1850','11级','950','3000','1950','12级','1050','200','2024.07'],
        ]
        calls={'n':0}
        def fake_engine(pic):
            calls['n']+=1
            # Call 1: top_boxes (low-res) misses title changeType and misses 性别/工作年限 headers
            # Call 2: footer_boxes
            # Call 3: high-res retry recovers title changeType, still leaves 性别 as gap for fill_header_gaps
            if calls['n']==2:
                return [],None
            out=[]
            if calls['n']>=3:
                out.append(([[10,5],[400,5],[400,25],[10,25]],'2024年事业单位工作人员调整工资标准花名册',0.98))
            a=len(identity);b=a+len(left)
            out.append(([[xs[a]+10,35],[xs[b]-10,35],[xs[b]-10,55],[xs[a]+10,55]],'变动前工资',0.95))
            out.append(([[xs[b]+10,35],[xs[b+len(right)]-10,35],[xs[b+len(right)]-10,55],[xs[b]+10,55]],'变动后工资',0.95))
            skip={'性别','工作年限'} if calls['n']==1 else {'性别'}
            for i,p in enumerate(full):
                if p in skip:continue
                out.append(([[xs[i]+10,80],[xs[i]+90,80],[xs[i]+90,105],[xs[i]+10,105]],p,0.95))
            return out,None

        doc,fields,verified,_,_=analyze_document(fake_engine,im,xs,bands,rows,['',''],['列'+str(i+1) for i in range(len(full))])
        self.assertEqual(doc.get('changeType'),'salary_standard')
        self.assertTrue(verified)
        self.assertEqual(fields[3],'性别')

    def test_2019_zhuanji_title_merged_id_name_and_contextual_amount_headings(self):
        # 1) Stamp noise trimmed after 花名册 and 专技等级变动 recognized as post_appointment
        doc = extract_document(
            [(200, 20, 900, 60, '事业单位专业技术人员专技等级变动花名册版源和社', 0.98)],
            [], 2000, 1200
        )
        self.assertEqual(doc.get('title'), '事业单位专业技术人员专技等级变动花名册')
        self.assertEqual(doc.get('changeType'), 'post_appointment')
        # Bare 金额 must not globally map to 补发金额
        self.assertEqual(header_label('金额'), '')

        # 2) Merged '人员编号姓名' + interior '岗位工资'+'金额' / '薪级'+'金额' + tail '月数'+'金额'
        xs = list(range(0, 19 * 100, 100))  # 18 columns
        boxes = [
            (0, 1, 600, 20, '事业单位专业技术人员专技等级变动花名册', 0.99),
            (xs[4] + 10, 30, xs[9] - 10, 50, '变动前工资', 0.96),
            (xs[9] + 10, 30, xs[14] - 10, 50, '变动后工资', 0.96),
            # Merged across col 0 [0..100] and col 1 [100..200]
            (10, 75, 190, 95, '人员编号姓名', 0.95),
            (210, 75, 290, 95, '工作时间', 0.95),
            (310, 75, 390, 95, '最高学历', 0.95),
            # Pre block: 小计, 岗位工资(职级), 金额, 薪级, 金额
            (410, 75, 490, 95, '小计', 0.95),
            (510, 65, 590, 80, '岗位工资', 0.95),
            (510, 82, 590, 98, '工资职级', 0.95),
            (610, 82, 690, 98, '金额', 0.95),
            (710, 82, 790, 98, '薪级', 0.95),
            (810, 82, 890, 98, '金额', 0.95),
            # Post block
            (910, 75, 990, 95, '小计', 0.95),
            (1010, 65, 1090, 80, '岗位工资', 0.95),
            (1010, 82, 1090, 98, '工资职级', 0.95),
            (1110, 82, 1190, 98, '金额', 0.95),
            (1210, 82, 1290, 98, '薪级', 0.95),
            (1310, 82, 1390, 98, '金额', 0.95),
            # Tail
            (1410, 75, 1490, 95, '月增资额', 0.95),
            (1510, 75, 1590, 95, '起薪年月', 0.95),
            (1610, 75, 1690, 95, '月数', 0.95),
            (1710, 75, 1790, 95, '金额', 0.95),
        ]
        h, ok = printed_headings(boxes, xs, 120, ['列' + str(i + 1) for i in range(18)])
        self.assertTrue(ok)
        self.assertEqual(h[0:2], ['人员编号', '姓名'])
        self.assertEqual(h[4:9], ['变动前小计', '变动前岗位等级', '变动前岗位工资', '变动前薪级', '变动前薪级工资'])
        self.assertEqual(h[9:14], ['变动后小计', '变动后岗位等级', '变动后岗位工资', '变动后薪级', '变动后薪级工资'])
        self.assertEqual(h[14:18], ['月增资额', '起薪年月', '补发月数', '补发金额'])

    def test_asymmetric_twin_yijiao_and_single_subtotal_stride_split(self):
        # 1) 2021 form: left has 2x 义教津贴, right has 1x 义教津贴 + 列N
        identity = ['序号', '人员编号', '姓名', '性别', '工作时间', '岗位等级', '薪级']
        left = ['小计', '岗位工资', '薪级工资', '义教津贴', '义教津贴']
        right = ['小计', '岗位工资', '薪级工资', '义教津贴', '']
        tail = ['', '', '补发月数', '补发金额']
        h, ok = self.layout(left, right, identity=identity, tail=tail)
        self.assertFalse(ok)
        self.assertEqual(h[7:12], ['变动前小计', '变动前岗位工资', '变动前薪级工资', '变动前义教津贴1', '变动前义教津贴2'])
        self.assertEqual(h[12:16], ['变动后小计', '变动后岗位工资', '变动后薪级工资', '变动后义教津贴1'])
        rows = [
            ['1', '001', '张三', '男', '1993.08', '专技7级', '29级', '6973', '2773', '2085', '1130', '985', '7413', '3037', '2261', '1130', '985', '440', '2021.10', '3', '1320'],
            ['2', '002', '李四', '女', '1998.08', '专技9级', '24级', '5778', '2174', '1595', '1024', '985', '6141', '2361', '1771', '1024', '985', '363', '2021.10', '3', '1089'],
        ]
        filled, all_ok = fill_header_gaps(h, rows, 'salary_standard')
        self.assertTrue(all_ok)
        self.assertEqual(filled[16:19], ['变动后义教津贴2', '月增资额', '起薪年月'])

        # 2) Single subtotal + trailing garbled summary rows + sparse 应计学龄 + zero-backpay tail
        id2 = ['序号', '人员编号', '姓名', '性别', '工作时间', '工作年限', '', '']
        l2 = ['', '岗位等级', '岗位工资', '薪级', '薪级工资', '义教津贴', '义教补贴']
        r2 = ['小计', '岗位等级', '岗位工资', '薪级', '薪级工资', '义教津贴', '义教补贴']
        t2 = ['月增资额', '起薪年月', '', '']
        h2, ok2 = self.layout(l2, r2, identity=id2, tail=t2)
        self.assertFalse(ok2)
        self.assertEqual(h2[15], '变动后小计')
        rows2 = [
            ['1', '001', '张三', '男', '1998.08', '25年', '3年', '大专', '6849', '专技8级', '2627', '28级', '2161', '1076', '985', '7313', '专技7级', '3037', '28级', '2161', '1130', '985', '464', '2022.12', '', ''],
            ['2', '002', '李四', '女', '1998.08', '25年', '', '大专', '6550', '专技8级', '2627', '25级', '1862', '1076', '985', '7014', '专技7级', '3037', '25级', '1862', '1130', '985', '464', '2022.12', '二', ''],
            ['7', '页小计', '', '', '', '', '', '--', '13399', '', '5254', '', '4023', '2152', '1970', '14327', '', '6074', '', '4023', '2260', '1970', '928', '', '', ''],
            ['Z', '计', '', '', '--', '', '', '', '13399', '--', '5254', '', '4023', '2152', '1970', '14327', '', '6074', '', '4023', '2260', '1970', '928', '', '', ''],
        ]
        filled2, all_ok2 = fill_header_gaps(h2, rows2, 'post_appointment', backpay_end_ym='2022-12')
        self.assertTrue(all_ok2)
        self.assertEqual(filled2[6:9], ['应计学龄', '最高学历', '变动前小计'])
        self.assertEqual(filled2[24:26], ['补发月数', '补发金额'])

    def test_simultaneous_missing_grade_salary_and_probation_mirror(self):
        # a6522362 pattern: both 变动前薪级工资 (empty/symbol on 见习试用) and 变动后薪级工资 (656) missing
        fields = [
            '序号', '人员编号', '姓名', '性别', '工作时间', '应计学龄', '最高学历',
            '变动前小计', '变动前岗位等级', '变动前岗位工资', '变动前薪级', '列12', '变动前义教津贴', '变动前义教补贴',
            '变动后小计', '变动后岗位等级', '变动后岗位工资', '变动后薪级', '列19', '变动后义教津贴', '变动后义教补贴',
            '月增资额', '起薪年月', '补发月数', '补发金额',
        ]
        rows = [
            ['1', '001', '张三', '女', '2025.09', '4年', '本科', '3961', '见习试用', '2398', '', '', '578', '985', '4464', '专技12级', '2118', '7级', '656', '705', '985', '503', '2026.09', '4', '2012'],
            ['2', '002', '李四', '男', '2025.09', '4年', '本科', '3961', '见习试用', '2398', '', '！', '578', '985', '4464', '专技12级', '2118', '7级', '656', '705', '985', '503', '2026.09', '4', '2012'],
        ]
        filled, all_ok = fill_header_gaps(fields, rows, 'probation_regular')
        self.assertTrue(all_ok)
        self.assertEqual(filled[11], '变动前薪级工资')
        self.assertEqual(filled[18], '变动后薪级工资')

    def test_col1_to_3_deadlock_and_column_index_banner_ignored(self):
        fields = ['列1', '列2', '列3', '性别', '工作时间', '变动前小计', '变动前岗位工资', '变动后小计', '变动后岗位工资']
        rows = [
            ['1', '2', '3', '4', '5', '6', '7', '8', '9'],
            ['1', '0012', '张三', '男', '2012.09', '2000', '2000', '2200', '2200'],
            ['2', '0013', '李四', '女', '2013.09', '2100', '2100', '2300', '2300'],
        ]
        filled, all_ok = fill_header_gaps(fields, rows, 'salary_standard')
        self.assertTrue(all_ok)
        self.assertEqual(filled[0:3], ['序号', '人员编号', '姓名'])


class DetectStrikeTests(unittest.TestCase):
    def setUp(self):
        self.xs = list(range(50, 951, 90))  # 10 columns, span=900
        self.bands = [(40, 84), (84, 128), (128, 172), (172, 216)]

    def test_detects_real_pen_strikethrough_and_explicit_warning(self):
        im = np.full((260, 1020, 3), 245, dtype=np.uint8)
        # Row 0: real thin pen strikethrough crossing 6 columns (~60% span)
        im[61:63, 70:620] = 35
        # Row 1: clean row
        # Row 2: explicit warning text should always pass through
        result = detect_strike(im, self.xs, self.bands, ['', '', '疑似划掉', ''])
        self.assertEqual(result, [0, 2])

    def test_recovers_slanted_pen_lines_with_small_gaps_at_both_sample_steps(self):
        for scale in (1, 2):
            with self.subTest(scale=scale):
                im = np.full((260, 1020 * scale, 3), 245, dtype=np.uint8)
                x = np.arange(80, 710)
                y = np.rint(np.linspace(57, 67, len(x))).astype(int)
                im[y, x * scale] = 30
                im[168 - y, x * scale] = 30
                im[:, 380 * scale:384 * scale] = 245
                xs = [c * scale for c in self.xs]
                self.assertEqual(detect_strike(im, xs, self.bands, []), [0, 1])

    def test_slanted_retry_rejects_short_marks_borders_faint_folds_and_two_columns(self):
        im = np.full((260, 1020, 3), 245, dtype=np.uint8)
        x = np.arange(80, 710)
        y = np.rint(np.linspace(57, 67, len(x))).astype(int)
        im[y[:350], x[:350]] = 30
        im[y + 22, x] = 30
        im[128:172, 50:950] = 120
        im[y + 88, x] = 84
        im[y + 132, x] = 30
        self.assertEqual(detect_strike(im, self.xs, self.bands[:3], []), [])
        wide = [50, 400, 740, 790, 840, 890, 950]
        self.assertEqual(detect_strike(im, wide, self.bands[3:], []), [])

    def test_rejects_full_row_dark_shadow_and_low_contrast_crease(self):
        im = np.full((260, 1020, 3), 240, dtype=np.uint8)
        # Row 0: full-height dark scanner shadow/smudge across 70% of row
        im[46:80, 70:700] = 110
        # Row 1: faint low-contrast crease on darkened scan (bg=120, crease=84 -> contrast 36 < 40)
        im[84:128, 50:950] = 120
        im[105:107, 70:700] = 84
        # Row 2: single wide dark bar only inside 2 columns (fails >= 3 columns gate)
        xs_wide = [50, 300, 550, 620, 690, 760, 830, 950]
        im[149:151, 60:540] = 30
        self.assertEqual(detect_strike(im, self.xs, self.bands[:2], ['', '']), [])
        self.assertEqual(detect_strike(im, xs_wide, [self.bands[2]], ['']), [])


class MultiDeviceResolutionTests(unittest.TestCase):
    def test_ocr_boxes_preserves_native_scaling_on_low_res_and_scales_down_high_res(self):
        # 1080px low-res strip stays unshrunk (factor=1.0) so native DBNet min-side scaling applies;
        # 3700px high-res strip scales down to max_width=2200 and maps coordinates back cleanly.
        low_res = np.full((180, 1080, 3), 255, dtype=np.uint8)
        high_res = np.full((500, 3700, 3), 255, dtype=np.uint8)
        seen_shapes = []
        def fake_engine(pic):
            seen_shapes.append(pic.shape[:2])
            return [([[100, 20], [300, 20], [300, 60], [100, 60]], '姓名', 0.96)], None
        boxes_low = ocr_boxes(fake_engine, low_res, x0=10, y0=5, max_width=2200)
        self.assertEqual(seen_shapes[0][1], 1080)
        self.assertAlmostEqual(boxes_low[0][0], 110.0, delta=0.5)
        boxes_hi = ocr_boxes(fake_engine, high_res, x0=0, y0=0, max_width=2200)
        self.assertEqual(seen_shapes[1][1], 2200)
        self.assertAlmostEqual(boxes_hi[0][0], 100.0 * (3700.0 / 2200.0), delta=0.5)

    def test_analyze_document_retries_footer_when_initial_pass_misses_approval_date(self):
        identity = ['序号', '人员编号', '姓名', '性别', '工作时间', '岗位等级']
        left = ['小计', '岗位工资', '薪级', '薪级工资']
        right = ['小计', '岗位工资', '薪级', '薪级工资']
        tail = ['月增资额', '起薪年月']
        full = identity + left + right + tail
        xs = list(range(0, (len(full) + 1) * 120, 120))
        im = np.full((800, xs[-1] + 10, 3), 255, dtype=np.uint8)
        bands = [(220, 260), (260, 300)]
        rows = [
            ['1', '1001', '张三', '男', '2012.09', '专技11级', '3000', '1950', '13级', '1050', '3200', '2050', '14级', '1150', '200', '2024.07'],
            ['2', '1002', '李四', '女', '2015.08', '专技12级', '2800', '1850', '11级', '950', '3000', '1950', '12级', '1050', '200', '2024.07'],
        ]
        calls = {'n': 0, 'widths': []}
        def fake_engine(pic):
            calls['n'] += 1
            calls['widths'].append(pic.shape[1])
            scale = pic.shape[1] / float(im.shape[1])
            if calls['n'] == 1:
                a = len(identity); b = a + len(left)
                out = [
                    ([[10 * scale, 5 * scale], [500 * scale, 5 * scale], [500 * scale, 30 * scale], [10 * scale, 30 * scale]], '2024年事业单位工作人员调整工资标准花名册', 0.98),
                    ([[(xs[a] + 10) * scale, 40 * scale], [(xs[b] - 10) * scale, 40 * scale], [(xs[b] - 10) * scale, 60 * scale], [(xs[a] + 10) * scale, 60 * scale]], '变动前工资', 0.96),
                    ([[(xs[b] + 10) * scale, 40 * scale], [(xs[b + len(right)] - 10) * scale, 40 * scale], [(xs[b + len(right)] - 10) * scale, 60 * scale], [(xs[b] + 10) * scale, 60 * scale]], '变动后工资', 0.96),
                ]
                for i, p in enumerate(full):
                    out.append(([[(xs[i] + 10) * scale, 90 * scale], [(xs[i] + 90) * scale, 90 * scale], [(xs[i] + 90) * scale, 120 * scale], [(xs[i] + 10) * scale, 120 * scale]], p, 0.95))
                return out, None
            if calls['n'] == 2:
                # First footer pass (max=1600) misses tiny approval date
                return [], None
            # Second footer pass (native DBNet scaling, max_width=1800) recovers approval date
            return [([[900 * scale, 40 * scale], [1300 * scale, 40 * scale], [1300 * scale, 70 * scale], [900 * scale, 70 * scale]], '2024年10月15日', 0.95)], None

        doc, _, verified, _, _ = analyze_document(fake_engine, im, xs, bands, rows, ['', ''], ['列' + str(i + 1) for i in range(len(full))])
        self.assertTrue(verified)
        self.assertEqual(doc.get('approvalDate'), '2024-10-15')
        self.assertEqual(calls['n'], 3)
        self.assertGreater(calls['widths'][2], calls['widths'][1])


if __name__=='__main__':unittest.main()
