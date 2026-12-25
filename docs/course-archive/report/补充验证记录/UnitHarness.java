import java.math.*;
import com.gts.common.Api;
public class UnitHarness {
    private static long requireIntegral(java.math.BigDecimal value, long min, long max, int code, String message) {
        if (value.remainder(java.math.BigDecimal.ONE).compareTo(java.math.BigDecimal.ZERO) != 0
                || value.compareTo(java.math.BigDecimal.valueOf(min)) < 0
                || value.compareTo(java.math.BigDecimal.valueOf(max)) > 0) {
            throw new Api.BizException(code, 400, message);
        }
        return value.longValueExact();
    }

record Rule(BigDecimal baseFactor, BigDecimal modeFactor, BigDecimal pointsRatio) {}
static long calc(BigDecimal distance, Rule rule) {
        BigDecimal baseline = distance.multiply(rule.baseFactor());
        BigDecimal actual = distance.multiply(rule.modeFactor());
        BigDecimal reduction = baseline.subtract(actual).max(BigDecimal.ZERO);
        long awarded = reduction.multiply(rule.pointsRatio())
                .setScale(0, RoundingMode.FLOOR)
                .longValueExact();

return awarded; }
public static void main(String[] args) {
try { long got=requireIntegral(new BigDecimal("1.5"),1,100,40041,"invalid"); System.out.println("BP-01|"+(got==40041?"PASS":"FAIL")+"|"+got); } catch(Api.BizException e) {System.out.println("BP-01|"+(e.code()==40041?"PASS":"FAIL")+"|"+e.code());}
try { long got=requireIntegral(new BigDecimal("0"),1,100,40041,"invalid"); System.out.println("BP-02|"+(got==40041?"PASS":"FAIL")+"|"+got); } catch(Api.BizException e) {System.out.println("BP-02|"+(e.code()==40041?"PASS":"FAIL")+"|"+e.code());}
try { long got=requireIntegral(new BigDecimal("101"),1,100,40041,"invalid"); System.out.println("BP-03|"+(got==40041?"PASS":"FAIL")+"|"+got); } catch(Api.BizException e) {System.out.println("BP-03|"+(e.code()==40041?"PASS":"FAIL")+"|"+e.code());}
try { long got=requireIntegral(new BigDecimal("2.0"),1,100,40041,"invalid"); System.out.println("BP-04|"+(got==2?"PASS":"FAIL")+"|"+got); } catch(Api.BizException e) {System.out.println("BP-04|"+(e.code()==2?"PASS":"FAIL")+"|"+e.code());}
try { long got=requireIntegral(new BigDecimal("1"),1,100,40041,"invalid"); System.out.println("BP-05|"+(got==1?"PASS":"FAIL")+"|"+got); } catch(Api.BizException e) {System.out.println("BP-05|"+(e.code()==1?"PASS":"FAIL")+"|"+e.code());}
try { long got=requireIntegral(new BigDecimal("100"),1,100,40041,"invalid"); System.out.println("BP-06|"+(got==100?"PASS":"FAIL")+"|"+got); } catch(Api.BizException e) {System.out.println("BP-06|"+(e.code()==100?"PASS":"FAIL")+"|"+e.code());}
try { long got=requireIntegral(new BigDecimal("-1"),0,100,40041,"invalid"); System.out.println("BP-07|"+(got==40041?"PASS":"FAIL")+"|"+got); } catch(Api.BizException e) {System.out.println("BP-07|"+(e.code()==40041?"PASS":"FAIL")+"|"+e.code());}
try { long got=requireIntegral(new BigDecimal("0"),0,100,40041,"invalid"); System.out.println("BP-08|"+(got==0?"PASS":"FAIL")+"|"+got); } catch(Api.BizException e) {System.out.println("BP-08|"+(e.code()==0?"PASS":"FAIL")+"|"+e.code());}
{long got=calc(new BigDecimal("10"),new Rule(new BigDecimal(".2"),new BigDecimal(".05"),new BigDecimal("10")));System.out.println("CALC-01|"+(got==15L?"PASS":"FAIL")+"|"+got);}
{long got=calc(new BigDecimal("10"),new Rule(new BigDecimal(".2"),new BigDecimal(".03"),new BigDecimal("10")));System.out.println("CALC-02|"+(got==17L?"PASS":"FAIL")+"|"+got);}
{long got=calc(new BigDecimal(".333"),new Rule(new BigDecimal(".2"),new BigDecimal(".05"),new BigDecimal("10")));System.out.println("CALC-03|"+(got==0L?"PASS":"FAIL")+"|"+got);}
{long got=calc(new BigDecimal("200"),new Rule(new BigDecimal(".2"),new BigDecimal(".05"),new BigDecimal("10")));System.out.println("CALC-04|"+(got==300L?"PASS":"FAIL")+"|"+got);}
{long got=calc(new BigDecimal("5"),new Rule(new BigDecimal(".2"),new BigDecimal(".3"),new BigDecimal("10")));System.out.println("CALC-05|"+(got==0L?"PASS":"FAIL")+"|"+got);}
{long got=calc(new BigDecimal("10"),new Rule(new BigDecimal(".2"),new BigDecimal(".2"),new BigDecimal("10")));System.out.println("CALC-06|"+(got==0L?"PASS":"FAIL")+"|"+got);}
{long got=calc(new BigDecimal("10"),new Rule(new BigDecimal(".2"),new BigDecimal("0"),new BigDecimal("10")));System.out.println("CALC-07|"+(got==20L?"PASS":"FAIL")+"|"+got);}
{long got=calc(new BigDecimal("10"),new Rule(new BigDecimal(".2"),new BigDecimal(".05"),new BigDecimal("0")));System.out.println("CALC-08|"+(got==0L?"PASS":"FAIL")+"|"+got);}
{long got=calc(new BigDecimal(".999"),new Rule(new BigDecimal("1.100000"),new BigDecimal(".098999"),new BigDecimal("1")));System.out.println("CALC-09|"+(got==0L?"PASS":"FAIL")+"|"+got);}
{long got=calc(new BigDecimal("2"),new Rule(new BigDecimal(".2"),new BigDecimal(".05"),new BigDecimal("10")));System.out.println("CALC-10|"+(got==3L?"PASS":"FAIL")+"|"+got);}
try{long got=calc(new BigDecimal("1"),new Rule(new BigDecimal("1000000000"),new BigDecimal("0"),new BigDecimal("100000000000")));System.out.println("CALC-11|FAIL|"+got);}catch(ArithmeticException e){System.out.println("CALC-11|PASS|ArithmeticException");}
}}