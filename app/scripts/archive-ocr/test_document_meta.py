import unittest
from document_meta import printed_headings, header_label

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

if __name__=='__main__':unittest.main()
